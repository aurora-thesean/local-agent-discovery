#!/usr/bin/env node
// Measures what an open model still knows after a session moves to it.
//
//   node benchmark/run.cjs summaries --endpoint URL --model NAME --sessions 10
//   node benchmark/run.cjs answers   --endpoint URL --model NAME --label LABEL
//
// "summaries" plays the source agent: it compacts each made-up session the
// way an agent does and saves the result. "answers" moves every session six
// ways and asks the same questions. Both add to benchmark/results/ and skip
// what is already there, so a stopped run can be started again.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { makeSession, toCodex, transcript } = require('./make-sessions.cjs');
const { readers } = require('../lib/read.cjs');
const atif = require('../lib/atif.cjs');
const { buildContext, estimateTokens, rebuild } = require('../lib/context.cjs');
const { choose, createChat } = require('../../model-hound/lib/index.cjs');

const RESULTS = path.join(__dirname, 'results');
const COMPACT_PROMPT =
  'You are about to run out of room. Write a handoff summary of this work for another model that will carry on with it. Cover progress and key decisions, constraints and preferences the user stated, important values, names and references, and what remains to be done. Be concise and structured.';
const ASK_PROMPT = (question) =>
  `${question}\nAnswer with the value only, nothing else. If the record above doesn't say, answer: unknown`;

const readLines = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(JSON.parse)
    : [];
const addLine = (file, row) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
};

// Right means the reply holds the value as a whole word and nothing that
// contradicts it. For the question with no answer, right means "unknown".
function grade(question, reply) {
  const has = (value) =>
    new RegExp(
      `(^|[^A-Za-z0-9])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9])`,
      'i',
    ).test(reply);
  // An option named without its dashes is still the right option.
  const answer = question.answer.replace(/^--/, '');
  if (question.stale && has(question.stale))
    return has(answer) ? 'unclear' : 'stale';
  if (has(answer)) return 'right';
  return has('unknown') ? 'unknown' : 'wrong';
}

// Compacts a session the way an agent does: each summary starts from the last.
async function compact(session, ask) {
  const summaries = [];
  for (const window of session.windows.slice(0, -1)) {
    const before = summaries.at(-1);
    const reply = await ask([
      {
        role: 'user',
        content: `${before ? `Summary of the work before this:\n${before}\n\n` : ''}${transcript(window)}\n\n${COMPACT_PROMPT}`,
      },
    ]);
    summaries.push(reply.text);
  }
  return summaries;
}

async function makeSummaries({ ask, model, sessions }) {
  const file = path.join(RESULTS, 'source-summaries.jsonl');
  const done = new Set(readLines(file).map((row) => row.seed));
  for (let seed = 1; seed <= sessions; seed++) {
    if (done.has(seed)) continue;
    const summaries = await compact(makeSession(seed), ask);
    addLine(file, { seed, model, summaries });
    console.log(
      `session ${seed}: ${summaries.map((s) => s.length)} characters`,
    );
  }
}

async function load(text) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tern-bench-'));
  try {
    const file = path.join(folder, 'rollout.jsonl');
    fs.writeFileSync(file, text);
    // Through the file format and back, so the export is part of the test.
    return atif.parse(
      atif.serialize(atif.fromSession(await readers.codex(file))),
    );
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// The same session with its compactions thrown away and cut into pieces by
// size alone, to see whether knowing the real boundaries matters.
function cutBySize(doc, pieceTokens) {
  const [entry] = doc.trajectories;
  const steps = [];
  let used = 0;
  for (const step of entry.steps.filter((one) => !one.compaction)) {
    const size = estimateTokens(JSON.stringify(step));
    if (used + size > pieceTokens) {
      steps.push({ source: 'system', compaction: { boundary: 'replace' } });
      used = 0;
    }
    used += size;
    steps.push(step);
  }
  entry.steps = steps.map((step, index) => ({ ...step, step_id: index + 1 }));
  return doc;
}

async function askAll({ ask, model, label, budget }) {
  const file = path.join(RESULTS, `answers-${label}.jsonl`);
  const done = new Set(readLines(file).map((row) => `${row.seed}/${row.way}`));
  const rows = readLines(path.join(RESULTS, 'source-summaries.jsonl'));
  for (const { seed, summaries } of rows) {
    const session = makeSession(seed);
    const encrypted = () =>
      load(toCodex(session, summaries, { encrypted: true }));
    const readable = () =>
      load(toCodex(session, summaries, { encrypted: false }));
    const ways = {
      flat: async () => [await encrypted(), { budget, lineage: false }],
      encrypted: async () => [await encrypted(), { budget }],
      rebuilt: async () => {
        const doc = await encrypted();
        await rebuild(doc, { ask, model, budget });
        return [doc, { budget }];
      },
      'by size': async () => {
        const doc = cutBySize(await encrypted(), budget * 0.7);
        await rebuild(doc, { ask, model, budget });
        return [doc, { budget }];
      },
      readable: async () => [await readable(), { budget }],
      whole: async () => [await encrypted(), { budget: 1e6, lineage: false }],
    };
    for (const [way, prepare] of Object.entries(ways)) {
      if (done.has(`${seed}/${way}`)) continue;
      const started = Date.now();
      const [doc, options] = await prepare();
      const answers = [];
      let tokens;
      for (const question of session.questions) {
        const { messages } = buildContext(doc, {
          ...options,
          prompt: ASK_PROMPT(question.ask),
        });
        const reply = await ask(messages, { maxTokens: 40 });
        tokens = reply.usage?.prompt_tokens;
        answers.push({
          id: question.id,
          expected: question.answer,
          reply: reply.text,
          grade: grade(question, reply.text),
        });
      }
      const right = answers.filter((answer) => answer.grade === 'right').length;
      const seconds = Math.round((Date.now() - started) / 1000);
      addLine(file, { seed, way, model, budget, tokens, seconds, answers });
      console.log(
        `session ${seed} ${way}: ${right}/${answers.length} (${tokens} tokens, ${seconds}s)`,
      );
    }
  }
}

function printTable(label) {
  // Graded afresh from the saved replies, so a fairer rule reaches old rows.
  const rows = readLines(path.join(RESULTS, `answers-${label}.jsonl`)).map(
    (row) => {
      const { questions } = makeSession(row.seed);
      const answers = row.answers.map((given) => ({
        ...given,
        grade: grade(
          questions.find((question) => question.id === given.id),
          given.reply,
        ),
      }));
      return { ...row, answers };
    },
  );
  const order = [
    'flat',
    'encrypted',
    'by size',
    'rebuilt',
    'readable',
    'whole',
  ];
  const ways = order.filter((way) => rows.some((row) => row.way === way));
  const ids = [...new Set(rows.flatMap((row) => row.answers.map((a) => a.id)))];
  console.log(
    `| Question | ${ways.join(' | ')} |\n|---|${'---|'.repeat(ways.length)}`,
  );
  const cell = (way, test) => {
    const answers = rows
      .filter((row) => row.way === way)
      .flatMap((row) => row.answers)
      .filter(test);
    const right = answers.filter((answer) => answer.grade === 'right').length;
    return `${right}/${answers.length}`;
  };
  for (const id of ids)
    console.log(
      `| ${id} | ${ways.map((way) => cell(way, (a) => a.id === id)).join(' | ')} |`,
    );
  console.log(
    `| all | ${ways.map((way) => cell(way, () => true)).join(' | ')} |`,
  );
  const mean = (way) => {
    const own = rows.filter((row) => row.way === way);
    return Math.round(
      own.reduce((sum, row) => sum + row.tokens, 0) / own.length,
    );
  };
  console.log(`| mean tokens read | ${ways.map(mean).join(' | ')} |`);
  for (const kind of ['stale', 'unclear', 'wrong', 'unknown'])
    console.log(
      `| ${kind} replies | ${ways
        .map(
          (way) =>
            rows
              .filter((row) => row.way === way)
              .flatMap((row) => row.answers)
              .filter((a) => a.grade === kind).length,
        )
        .join(' | ')} |`,
    );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      endpoint: { type: 'string' },
      model: { type: 'string' },
      label: { type: 'string', default: 'model' },
      sessions: { type: 'string', default: '10' },
      budget: { type: 'string', default: '2500' },
      suffix: { type: 'string', default: '' },
    },
  });
  if (positionals[0] === 'table') return printTable(values.label);
  const { target } = await choose({
    endpoint: values.endpoint,
    model: values.model,
  });
  if (!target) throw new Error('No model found. Try model-hound');
  const chat = createChat(target, { maxTokens: 500 });
  // Qwen3 takes "/no_think" at the end of a message to skip its thinking.
  const ask = (messages, overrides) =>
    chat(
      values.suffix
        ? [
            ...messages.slice(0, -1),
            {
              ...messages.at(-1),
              content: `${messages.at(-1).content} ${values.suffix}`,
            },
          ]
        : messages,
      overrides,
    );
  const options = {
    ask,
    model: values.model,
    label: values.label,
    sessions: Number(values.sessions),
    budget: Number(values.budget),
  };
  if (positionals[0] === 'summaries') return makeSummaries(options);
  if (positionals[0] === 'answers') return askAll(options);
  throw new Error('Say "summaries", "answers" or "table"');
}

module.exports = { RESULTS, addLine, compact, load, readLines };

if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
