#!/usr/bin/env node
// Measures whether an open model can do the next step of inherited work, and
// how long it takes.
//
//   node benchmark/next-step.cjs summaries --endpoint URL --model NAME
//   node benchmark/next-step.cjs jobs      --endpoint URL --model NAME --label LABEL
//   node benchmark/next-step.cjs table     --label LABEL
//
// "summaries" plays the source agent. "jobs" hands every job in tasks.cjs to
// the model six ways and runs the code it writes. This executes code that a
// model wrote: see grade-code.cjs for what holds it back. Both add to
// benchmark/results/ and skip what's already there.
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { TASKS, makeTaskSession, rulesOf } = require('./tasks.cjs');
const { gradeCode } = require('./grade-code.cjs');
const { toCodex } = require('./make-sessions.cjs');
const { RESULTS, addLine, compact, load, readLines } = require('./run.cjs');
const { buildContext, rebuild } = require('../lib/context.cjs');

const SOURCE = path.join(RESULTS, 'next-step-source-summaries.jsonl');
const ANSWER = (task) =>
  `Reply with the complete contents of \`${task.file}\` as one JavaScript code block, using CommonJS exports, and nothing else.`;

// Some servers pass on a model's thinking as part of the text. Only what
// comes after it is the reply.
function finalPart(text) {
  const channel = text.lastIndexOf('<|channel|>final');
  if (channel >= 0)
    return text.slice(text.indexOf('<|message|>', channel) + 11);
  if (text.includes('<|channel|>')) return '';
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/, '');
}

// llama-cpp-python leaves token counts out of a stream, but counts on request.
async function countTokens(endpoint, messages) {
  const response = await fetch(new URL('/extras/tokenize/count', endpoint), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ input: messages.map((m) => m.content).join('\n') }),
  }).catch(() => undefined);
  return response?.ok ? (await response.json()).count : undefined;
}

// Asks with streaming on, so that the first word can be timed.
function createTimedChat({ endpoint, model, suffix }) {
  const url = new URL(`${endpoint.replace(/\/+$/, '')}/chat/completions`);
  const client = url.protocol === 'https:' ? https : http;
  return (messages, maxTokens) =>
    new Promise((resolve, reject) => {
      const sent = messages.map((message, index) =>
        suffix && index === messages.length - 1
          ? { ...message, content: `${message.content} ${suffix}` }
          : message,
      );
      const started = performance.now();
      const seconds = () => (performance.now() - started) / 1000;
      const request = client.request(
        url,
        { method: 'POST', headers: { 'content-type': 'application/json' } },
        (response) => {
          let buffer = '';
          let text = '';
          let pieces = 0;
          let first;
          let usage;
          let stopped;
          response.setEncoding('utf8');
          response.on('error', reject);
          response.on('data', (chunk) => {
            buffer += chunk;
            const lines = buffer.split('\n');
            buffer = lines.pop();
            for (const line of lines) {
              if (!line.startsWith('data: {')) continue;
              const event = JSON.parse(line.slice(6));
              usage = event.usage || usage;
              const [choice] = event.choices || [];
              stopped = choice?.finish_reason || stopped;
              const piece =
                choice?.delta?.content || choice?.delta?.reasoning_content;
              if (!piece) continue;
              first ??= seconds();
              pieces++;
              if (choice.delta.content) text += choice.delta.content;
            }
          });
          response.on('end', async () => {
            if (response.statusCode >= 300)
              return reject(
                new Error(`${url.host} answered ${response.statusCode}`),
              );
            const total = seconds();
            // One streamed piece is one token on llama.cpp.
            const written = usage?.completion_tokens || pieces;
            resolve({
              text: finalPart(text).trim(),
              cut: stopped === 'length',
              first,
              total,
              written,
              read: usage?.prompt_tokens ?? (await countTokens(url, sent)),
            });
          });
        },
      );
      request.on('error', reject);
      request.end(
        JSON.stringify({
          model,
          messages: sent,
          max_tokens: maxTokens,
          temperature: 0,
          stream: true,
          stream_options: { include_usage: true },
        }),
      );
    });
}

const round = (value) => value && Math.round(value * 100) / 100;
const timesOf = ({ first, total, written, read, cut }) => ({
  first: round(first),
  total: round(total),
  written,
  read,
  cut,
});

async function makeSummaries({ chat, model }) {
  const done = new Set(readLines(SOURCE).map((row) => row.job));
  for (const task of TASKS) {
    if (done.has(task.id)) continue;
    const ask = async (messages) => {
      const reply = await chat(messages, 3000);
      if (reply.cut || !reply.text) throw new Error(`${task.id}: no summary`);
      return reply;
    };
    const summaries = await compact(makeTaskSession(task), ask);
    addLine(SOURCE, { job: task.id, model, summaries });
    console.log(`${task.id}: ${summaries.map((s) => s.length)} characters`);
  }
}

async function runJobs({ chat, model, label, budget, maxTokens, only }) {
  const file = path.join(RESULTS, `next-step-${label}.jsonl`);
  const done = new Set(readLines(file).map((row) => `${row.job}/${row.way}`));
  for (const { job, summaries } of readLines(SOURCE)) {
    const task = TASKS.find((one) => one.id === job);
    const session = makeTaskSession(task);
    const prompt = `${task.next}\n\n${ANSWER(task)}`;
    const from = (doc, options) =>
      buildContext(doc, { prompt, ...options }).messages;
    const doc = (encrypted) => load(toCodex(session, summaries, { encrypted }));
    const ways = {
      none: () => [{ role: 'user', content: prompt }],
      rules: () => [
        {
          role: 'user',
          content: `${task.next}\n\nWhat we agreed:\n${rulesOf(task)
            .map((rule) => `- ${rule.rule}`)
            .join('\n')}\n\n${ANSWER(task)}`,
        },
      ],
      flat: async () => from(await doc(true), { budget, lineage: false }),
      rebuilt: async (note) => {
        const record = await doc(true);
        const calls = [];
        const ask = async (messages) => {
          const reply = await chat(messages, 1200);
          calls.push(timesOf(reply));
          return reply;
        };
        await rebuild(record, { ask, model, budget });
        note.rebuild = calls;
        note.summary = record.trajectories[0].steps.findLast(
          (step) => step.compaction,
        ).compaction.summary;
        return from(record, { budget });
      },
      readable: async () => from(await doc(false), { budget }),
      whole: async () => from(await doc(true), { budget: 1e6, lineage: false }),
    };
    for (const [way, prepare] of Object.entries(ways)) {
      if (done.has(`${job}/${way}`) || (only && !only.includes(way))) continue;
      const row = { job, way, model, budget };
      const messages = await prepare(row);
      const tries = [];
      // Servers keep the last prompt. Something unrelated first makes every
      // first try start cold.
      await chat([{ role: 'user', content: 'Hi' }], 1);
      // One second chance, with only what running the code would show anyone.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const reply = await chat(messages, maxTokens);
        const result = gradeCode(task, reply.text);
        tries.push({ ...timesOf(reply), result, reply: reply.text });
        messages.push({
          role: 'assistant',
          content: reply.text || '(nothing)',
        });
        if (result.runs && result.core) break;
        messages.push({
          role: 'user',
          content: `Running that gave: ${result.error}\nFix it. ${ANSWER(task)}`,
        });
      }
      // The same conversation once more, to time a prompt the server has kept.
      if (messages.at(-1).role === 'assistant')
        messages.push({ role: 'user', content: 'Thanks. Reply with: ok' });
      row.next = timesOf(await chat(messages, 1));
      row.tries = tries;
      addLine(file, row);
      const last = tries.at(-1);
      console.log(
        `${job} ${way}: ${last.result.done ? 'done' : JSON.stringify(last.result.rules || last.result.error)} (${tries.map((one) => Math.round(one.total))}s, rebuild ${Math.round((row.rebuild || []).reduce((sum, call) => sum + call.total, 0))}s)`,
      );
    }
  }
}

function printTable(label) {
  const all = readLines(path.join(RESULTS, `next-step-${label}.jsonl`));
  const order = ['none', 'rules', 'flat', 'rebuilt', 'readable', 'whole'];
  const ways = order.filter((way) => all.some((row) => row.way === way));
  const of = (way) => all.filter((row) => row.way === way);
  const line = (name, cell) =>
    console.log(
      `| ${name} | ${ways.map((way) => cell(of(way))).join(' | ')} |`,
    );
  const last = (row) => row.tries.at(-1).result;
  const share = (test) => (rows) =>
    `${rows.filter(test).length}/${rows.length}`;
  const mean = (value) => (rows) => {
    const values = rows.map(value).filter((one) => one !== undefined);
    if (!values.length) return '-';
    const average = values.reduce((sum, one) => sum + one, 0) / values.length;
    return average < 10 ? average.toFixed(1) : String(Math.round(average));
  };
  const sum = (list, key) => (list || []).reduce((n, one) => n + one[key], 0);
  console.log(`| | ${ways.join(' | ')} |\n|---|${'---|'.repeat(ways.length)}`);
  line(
    'Finished: every test passes',
    share((row) => last(row).done),
  );
  line(
    'Finished on the first try',
    share((row) => row.tries[0].result.done),
  );
  line(
    'Does the basic job',
    share((row) => last(row).core),
  );
  for (const [rule, name] of [
    ['stated', 'Keeps the rule the user stated in window 1'],
    ['settled', 'Keeps what the agent settled in window 2'],
    ['changed', 'Keeps the rule changed in window 3'],
  ])
    line(
      name,
      share((row) => last(row).rules?.[rule]),
    );
  line(
    'Tokens read, first try',
    mean((row) => row.tries[0].read),
  );
  line(
    'Seconds to the first word',
    mean((row) => row.tries[0].first),
  );
  line(
    'Tokens written, first try',
    mean((row) => row.tries[0].written),
  );
  line(
    'Tokens read per second',
    mean((row) => row.tries[0].read && row.tries[0].read / row.tries[0].first),
  );
  line(
    'Tokens written per second',
    mean((row) => {
      const { written, total, first } = row.tries[0];
      return (written - 1) / (total - first);
    }),
  );
  line(
    'Seconds to answer, all tries',
    mean((row) => sum(row.tries, 'total')),
  );
  line(
    'Seconds to rebuild the summaries',
    mean((row) => row.rebuild && sum(row.rebuild, 'total')),
  );
  line(
    'Seconds per job, everything',
    mean((row) => sum(row.tries, 'total') + sum(row.rebuild, 'total')),
  );
  line('Seconds per finished job', (rows) => {
    const finished = rows.filter((row) => last(row).done).length;
    const spent = rows.reduce(
      (n, row) => n + sum(row.tries, 'total') + sum(row.rebuild, 'total'),
      0,
    );
    return finished ? String(Math.round(spent / finished)) : 'none';
  });
  line(
    'Seconds to the first word, next message',
    mean((row) => row.next.first),
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      endpoint: { type: 'string' },
      model: { type: 'string', default: 'local' },
      label: { type: 'string', default: 'model' },
      budget: { type: 'string', default: '2500' },
      'max-tokens': { type: 'string', default: '1500' },
      ways: { type: 'string' },
      suffix: { type: 'string', default: '' },
    },
  });
  if (positionals[0] === 'table') return printTable(values.label);
  const options = {
    chat: createTimedChat(values),
    model: values.model,
    label: values.label,
    budget: Number(values.budget),
    maxTokens: Number(values['max-tokens']),
    only: values.ways?.split(','),
  };
  if (positionals[0] === 'summaries') return makeSummaries(options);
  if (positionals[0] === 'jobs') return runJobs(options);
  throw new Error('Say "summaries", "jobs" or "table"');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
