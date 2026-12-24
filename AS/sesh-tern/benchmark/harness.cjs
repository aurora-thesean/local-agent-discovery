#!/usr/bin/env node
// Has a local model carry on inherited work inside the Codex CLI, with its
// tools, and grades the file it leaves behind.
//
//   node benchmark/harness.cjs run   --codex PATH --server URL --model NAME --label LABEL
//   node benchmark/harness.cjs table --label LABEL
//
// --instructions FILE replaces the instructions that Codex gives every model.
// --only-first-system keeps Codex from sending instructions after the start,
// which some chat templates refuse.
//
// The server must offer /v1/responses and /v1/chat/completions, as
// llama-server does. Each run gets its own Codex home and working folder, and
// Codex keeps the model's commands in its sandbox. Results are added to
// benchmark/results/, and runs already there are skipped.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { TASKS, makeTaskSession, rulesOf } = require('./tasks.cjs');
const { gradeCode } = require('./grade-code.cjs');
const { toCodex } = require('./make-sessions.cjs');

const RESULTS = path.join(__dirname, 'results');
const TERN = path.join(__dirname, '../bin/sesh-tern.cjs');

const readLines = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const addLine = (file, row) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
};

// Tools and texts that a coding job doesn't need, so a small model reads less.
const LEFT_OUT = ['multi_agent', 'goals', 'plugins', 'apps', 'view_image'];
const COMPACTING = 'CONTEXT CHECKPOINT COMPACTION';

const LATER = ['permissions', 'collaboration_mode', 'apps'];

const config = (
  port,
  model,
  window,
  limit,
  { instructions, 'only-first-system': onlyFirst },
) => `${
  instructions
    ? `model_instructions_file = ${JSON.stringify(path.resolve(instructions))}\n`
    : ''
}${onlyFirst ? LATER.map((name) => `include_${name}_instructions = false\n`).join('') : ''}model = "${model}"
model_provider = "local"
model_context_window = ${window}
model_auto_compact_token_limit = ${limit}
approval_policy = "never"
sandbox_mode = "workspace-write"
web_search = "disabled"
check_for_update_on_startup = false
[model_providers.local]
name = "local"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
stream_idle_timeout_ms = 1800000
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
[skills.bundled]
enabled = false
[features]
${LEFT_OUT.map((name) => `${name} = false`).join('\n')}
`;

// Stands between Codex and the server, passes everything on, and notes times.
function startWatcher(server) {
  const calls = [];
  const watcher = http.createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const body = Buffer.concat(parts);
      const call = { compacting: body.includes(COMPACTING) };
      const started = performance.now();
      const seconds = () => Math.round(performance.now() - started) / 1000;
      const onward = http.request(
        new URL(request.url, server),
        {
          method: request.method,
          headers: { 'content-type': 'application/json' },
        },
        (answer) => {
          response.writeHead(answer.statusCode, {
            'content-type': answer.headers['content-type'] || 'text/plain',
          });
          let text = '';
          answer.on('data', (part) => {
            text += part;
            if (
              call.first === undefined &&
              /_text\.delta|arguments\.delta|content":"/.test(text)
            )
              call.first = seconds();
            response.write(part);
          });
          answer.on('end', () => {
            call.total = seconds();
            if (answer.statusCode >= 300) call.error = text.slice(0, 300);
            const done = text
              .split('\n')
              .findLast(
                (line) =>
                  line.startsWith('data: {') &&
                  /response\.completed|"usage":\{/.test(line),
              );
            const last = tryJson(done ? done.slice(6) : text);
            const usage = last?.response?.usage || last?.usage;
            call.read = usage?.input_tokens ?? usage?.prompt_tokens;
            call.kept = (
              usage?.input_tokens_details || usage?.prompt_tokens_details
            )?.cached_tokens;
            call.written = usage?.output_tokens ?? usage?.completion_tokens;
            if (request.method === 'POST') calls.push(call);
            response.end();
          });
        },
      );
      onward.on('error', () => response.destroy());
      response.on('close', () => onward.destroy());
      onward.end(body);
    });
  });
  return new Promise((resolve) =>
    watcher.listen(0, '127.0.0.1', () =>
      resolve({
        calls,
        port: watcher.address().port,
        stop: () => watcher.close(),
      }),
    ),
  );
}

function tryRead(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return undefined;
  }
}

function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// The folder the session was about, with the files and scripts it read.
function makeWorkspace(folder, session) {
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  };
  put('package.json', `{ "name": "${session.project}", "private": true }\n`);
  for (const turn of session.windows.flat()) {
    const [program, name] = (turn.command || '').split(' ');
    if (program === 'cat') put(name, `${turn.output}\n`);
    if (program === 'node')
      put(name, `console.log(${JSON.stringify(turn.output)});\n`);
  }
}

// The made-up session, addressed so that Codex can find and resume it.
function rollout(session, folder, id) {
  const summaries = session.windows.slice(1).map(() => 'x'.repeat(2000));
  const lines = toCodex(session, summaries, { encrypted: true })
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((line) => line.type !== 'turn_context')
    // Codex logs the model's thinking in a form only OpenAI can read.
    .flatMap((line) =>
      line.payload.role === 'user'
        ? [
            line,
            {
              ...line,
              payload: {
                type: 'reasoning',
                summary: [],
                encrypted_content: 'c3RhbmQtaW4=',
              },
            },
          ]
        : [line],
    );
  Object.assign(lines[0].payload, {
    id,
    session_id: id,
    timestamp: lines[0].timestamp,
    cwd: folder,
    originator: 'codex_exec',
    source: 'exec',
  });
  return lines;
}

const roomFor = (way, { window, limit }) =>
  ['roomy', 'list', 'notes'].includes(way) ? Math.floor(window * 0.9) : limit;

const write = (file, lines) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
  );
};

function runCodex(codex, args, { home, folder, minutes }) {
  return new Promise((resolve) => {
    const child = spawn(codex, args, {
      cwd: folder,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CODEX_HOME: home,
        LANG: 'C.UTF-8',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (part) => (output += part));
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      process.kill(-child.pid, 'SIGKILL');
    }, minutes * 60000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, late, output });
    });
  });
}

// The files in the folder don't show how to export anything, so it's said.
const STYLE =
  'Use CommonJS (`module.exports = { ... }`) and no packages. Change no other file.';

const EVERYTHING =
  'everything that was agreed about how the work must be done. Include what the user asked for, what the user changed later (only the newest version counts), and what you settled yourself after seeing a result. Leave out what you only read.';
const LIST_FIRST = `Before you start, go back through this session and list ${EVERYTHING} Then do the next step and keep to every line of your list.`;
const ONLY_LIST = `Don't write or run anything yet. Go back through this session and list ${EVERYTHING} One line each, with exact names and values. Answer with the list and nothing else.`;

const WAYS = {
  // Nothing inherited.
  none: ({ task }) => ({ prompt: task.next }),
  // Nothing inherited, but the three rules written out.
  rules: ({ task }) => ({
    prompt: `${task.next}\n\nWhat we agreed:\n${rulesOf(task)
      .map((rule) => `- ${rule.rule}`)
      .join('\n')}`,
  }),
  // `codex fork` onto the local model, from the log exactly as Codex left it.
  asis: ({ task, lines }) => ({ prompt: task.next, fork: lines }),
  // The same fork, from a copy without the records that only OpenAI can read.
  // Codex compacts it when it's too long.
  plain: ({ task, lines }) => ({
    prompt: task.next,
    fork: lines.filter(
      (line) => line.type !== 'compacted' && line.payload.type !== 'reasoning',
    ),
  }),
  // Like roomy, but the model is told to list what was agreed before it starts.
  list: (job) => ({
    ...WAYS.plain(job),
    prompt: `${LIST_FIRST}\n\n${job.task.next}`,
  }),
  // Two steps: a fork that only writes down what was agreed, then a new session
  // that starts from that list and never sees the old one.
  notes: ({ task, ...job }) => ({
    ...WAYS.plain({ task, ...job }),
    prompt: ONLY_LIST,
    after: (list) => `${task.next}\n\nWhat we agreed:\n${list}`,
  }),
  // Like plain, but Codex may fill nearly the whole window, so this session
  // fits and nothing is compacted.
  roomy: (job) => WAYS.plain(job),
  // A new session that is only told where the old log is.
  pointer: ({ task, lines, folder }) => {
    write(path.join(folder, 'previous-session.jsonl'), lines);
    return {
      prompt: `The session before this one is logged in previous-session.jsonl. Look up there what was agreed.\n\n${task.next}`,
    };
  },
  // The sesh-tern command itself, given the log as Codex left it. It finds out
  // the rest, so --window, --limit and --instructions don't count here.
  command: ({ task, lines }) => ({
    prompt: task.next,
    fork: lines,
    tern: true,
  }),
};

async function runAll(options) {
  const { codex, server, model, label, window, minutes } = options;
  const file = path.join(RESULTS, `harness-${label}.jsonl`);
  const done = new Set(readLines(file).map((row) => `${row.job}/${row.way}`));
  for (const task of TASKS) {
    if (options.jobs && !options.jobs.includes(task.id)) continue;
    for (const way of options.ways) {
      if (done.has(`${task.id}/${way}`)) continue;
      // Apart from each other, or a search in the folder above the job finds
      // Codex's own logs.
      const [top, home] = ['.tern-run-', '.tern-home-'].map((name) =>
        fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), name))),
      );
      const watcher = await startWatcher(server);
      try {
        const folder = path.join(top, task.project);
        const session = makeTaskSession(task);
        const asked = { ...task, next: `${task.next} ${STYLE}` };
        makeWorkspace(folder, session);
        fs.writeFileSync(
          path.join(home, 'config.toml'),
          config(
            watcher.port,
            model,
            window,
            roomFor(way, options),
            options,
          ),
        );
        const id = crypto.randomUUID();
        const lines = rollout(session, folder, id);
        const started = performance.now();
        const { prompt, fork, after, tern } = await WAYS[way]({
          task: asked,
          lines,
          folder,
        });
        if (fork)
          write(
            path.join(
              home,
              'sessions/2026/01/05',
              `rollout-2026-01-05T09-00-00-${id}.jsonl`,
            ),
            fork,
          );
        const listed = path.join(home, 'list.txt');
        let run = tern
          ? await runCodex(
              process.execPath,
              [
                TERN,
                id,
                prompt,
                `--codex=${codex}`,
                `--endpoint=http://127.0.0.1:${watcher.port}`,
              ],
              { home, folder, minutes },
            )
          : await runCodex(
              codex,
              [
                'exec',
                ...(fork ? ['fork', '-c', 'model_provider=local'] : []),
                '--skip-git-repo-check',
                ...(after ? ['-o', listed] : []),
                ...(fork ? [id] : []),
                prompt,
              ],
              { home, folder, minutes },
            );
        const list = after && tryRead(listed);
        const firstCalls = watcher.calls.length;
        if (list)
          run = await runCodex(
            codex,
            ['exec', '--skip-git-repo-check', after(list)],
            { home, folder, minutes },
          );
        const seconds = Math.round((performance.now() - started) / 1000);
        const target = path.join(folder, task.file);
        const code = fs.existsSync(target)
          ? fs.readFileSync(target, 'utf8')
          : null;
        const result =
          code === null
            ? { runs: false, done: false, error: 'no file' }
            : gradeCode(task, '```js\n' + code + '\n```');
        addLine(file, {
          job: task.id,
          way,
          model,
          window,
          limit: roomFor(way, options),
          instructions:
            options.instructions && path.basename(options.instructions),
          seconds,
          exit: run.code,
          late: run.late,
          result,
          list,
          calls: watcher.calls.map((call, index) => ({
            ...call,
            preparing: (list && index < firstCalls) || undefined,
          })),
          code,
          output: run.output.replaceAll(top, '').slice(-3000),
        });
        console.log(
          `${task.id} ${way}: ${result.done ? 'done' : JSON.stringify(result.rules || result.error)} ${seconds}s, ${watcher.calls.length} calls`,
        );
      } finally {
        watcher.stop();
        for (const one of [top, home])
          fs.rmSync(one, { recursive: true, force: true });
      }
    }
  }
}

// Labels with commas are read together, and a later one replaces the same job
// and way in an earlier one.
function printTable(labels, jobs) {
  const latest = new Map();
  for (const label of labels.split(','))
    for (const row of readLines(path.join(RESULTS, `harness-${label}.jsonl`)))
      if (!jobs || jobs.includes(row.job))
        latest.set(`${row.job}/${row.way}`, row);
  const all = [...latest.values()];
  // 'tern' is what sesh-tern did before it was cut down to one command.
  const ways = [...Object.keys(WAYS), 'tern'].filter((way) =>
    all.some((row) => row.way === way),
  );
  const line = (name, cell) =>
    console.log(
      `| ${name} | ${ways.map((way) => cell(all.filter((row) => row.way === way))).join(' | ')} |`,
    );
  const share = (test) => (rows) =>
    `${rows.filter(test).length}/${rows.length}`;
  const show = (value) =>
    Number.isFinite(value)
      ? value < 10
        ? value.toFixed(1)
        : String(Math.round(value))
      : '-';
  const total = (list, value) =>
    list.reduce((sum, one) => sum + (value(one) || 0), 0);
  const mean = (value) => (rows) => show(total(rows, value) / rows.length);
  // Rates come from all calls together, counting only what was really read.
  const rate = (amount, time) => (rows) => {
    const calls = rows
      .flatMap((row) => row.calls)
      .filter((call) => call.first && call.written);
    return show(total(calls, amount) / total(calls, time));
  };
  console.log(`| | ${ways.join(' | ')} |\n|---|${'---|'.repeat(ways.length)}`);
  line(
    'Finished: every test passes',
    share((row) => row.result.done),
  );
  line(
    'Left a file that runs',
    share((row) => row.result.runs),
  );
  line(
    'Does the basic job',
    share((row) => row.result.core),
  );
  line(
    'Keeps the rule the user stated',
    share((row) => row.result.rules?.stated),
  );
  line(
    'Keeps what the agent settled',
    share((row) => row.result.rules?.settled),
  );
  line(
    'Keeps the rule the user changed',
    share((row) => row.result.rules?.changed),
  );
  line(
    'Seconds per job',
    mean((row) => row.seconds),
  );
  line(
    'of which writing the list, or rebuilding',
    mean((row) =>
      total(
        row.calls.filter((call) => call.preparing),
        (call) => call.total,
      ),
    ),
  );
  line(
    'of which Codex compacting',
    mean((row) =>
      total(
        row.calls.filter((call) => call.compacting),
        (call) => call.total,
      ),
    ),
  );
  line(
    'Requests to the model per job',
    mean((row) => row.calls.length),
  );
  line(
    'Seconds to the first word of a job',
    mean((row) => row.calls.find((call) => !call.preparing)?.first),
  );
  line(
    'Tokens read per second',
    rate(
      (call) => call.read - (call.kept || 0),
      (call) => call.first,
    ),
  );
  line(
    'Tokens written per second',
    rate(
      (call) => call.written,
      (call) => call.total - call.first,
    ),
  );
  line('Share of reading saved by the cache', (rows) => {
    const calls = rows.flatMap((row) => row.calls);
    return `${Math.round((100 * total(calls, (call) => call.kept)) / total(calls, (call) => call.read))}%`;
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      codex: { type: 'string', default: 'codex' },
      server: { type: 'string', default: 'http://127.0.0.1:8080' },
      model: { type: 'string', default: 'local' },
      label: { type: 'string', default: 'model' },
      ways: { type: 'string', default: Object.keys(WAYS).join(',') },
      jobs: { type: 'string' },
      window: { type: 'string', default: '16384' },
      limit: { type: 'string', default: '9000' },
      instructions: { type: 'string' },
      'only-first-system': { type: 'boolean' },
      minutes: { type: 'string', default: '45' },
    },
  });
  if (positionals[0] === 'table')
    return printTable(values.label, values.jobs?.split(','));
  if (positionals[0] !== 'run') throw new Error('Say "run" or "table"');
  await runAll({
    ...values,
    ways: values.ways.split(','),
    jobs: values.jobs?.split(','),
    window: Number(values.window),
    limit: Number(values.limit),
    minutes: Number(values.minutes),
  });
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });

module.exports = { startWatcher };
