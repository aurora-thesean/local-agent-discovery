// The whole command runs against a stand-in model server and a stand-in Codex
// that writes down what it was given. The sessions are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const fake = require('../../model-hound/test/fakes.cjs');
const { findSession } = require('../lib/find.cjs');
const { makeCopy, readSession } = require('../lib/copy.cjs');
const { startRelay } = require('../lib/relay.cjs');

const TERN = path.join(__dirname, '../bin/sesh-tern.cjs');
const OLD = '0199a213-81a0-7800-8aa0-bbab2a035a53';
const NEW = '0199a214-81a0-7800-8aa0-bbab2a035a53';

const said = (role, text) => ({
  type: 'message',
  role,
  content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
});
const line = (type, payload) => ({
  timestamp: '2026-01-05T09:00:00.000Z',
  type,
  payload,
});
const record = (payload) => line('response_item', payload);

// One of everything that a log from OpenAI's own service can hold.
const everything = () => [
  record(said('developer', 'Old permissions')),
  record(said('user', '<environment_context>old</environment_context>')),
  line('turn_context', { sandbox_policy: { type: 'workspace-write' } }),
  line('event_msg', { type: 'user_message', message: 'Tidy the shed' }),
  record(said('user', 'Tidy the shed')),
  record({ type: 'reasoning', summary: [], encrypted_content: 'sealed' }),
  record({ ...said('assistant', 'Rakes go left.'), encrypted_content: 'x' }),
  record({
    type: 'custom_tool_call',
    call_id: 'c1',
    name: 'apply_patch',
    status: 'completed',
    input: '*** Begin Patch',
  }),
  record({ type: 'custom_tool_call_output', call_id: 'c1', output: 'Done' }),
  record({
    type: 'function_call',
    call_id: 'c2',
    namespace: 'mcp__shed__',
    name: 'look',
    arguments: '{}',
  }),
  record({
    type: 'function_call_output',
    call_id: 'c2',
    output: [
      { type: 'input_text', text: 'a rake' },
      { type: 'input_image', image_url: 'data:made-up' },
    ],
  }),
  record({ type: 'web_search_call', status: 'completed' }),
  line('compacted', {
    message: '',
    replacement_history: [{ type: 'compaction', encrypted_content: 'sealed' }],
  }),
  line('event_msg', { type: 'token_count', info: {} }),
  record(said('assistant', 'The shed is tidy.')),
];

function place(home, id, lines, { cwd, day = '05', ...meta } = {}) {
  const folder = path.join(home, 'sessions/2026/01', day);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `rollout-2026-01-${day}T09-00-00-${id}.jsonl`);
  const first = line('session_meta', { id, cwd, source: 'cli', ...meta });
  fs.writeFileSync(
    file,
    [first, ...lines].map((one) => `${JSON.stringify(one)}\n`).join(''),
  );
  return file;
}

function rooms(t) {
  const top = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'sesh-tern-')),
  );
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const [home, work, logs] = ['codex', 'work', 'hound'].map((name) => {
    fs.mkdirSync(path.join(top, name));
    return path.join(top, name);
  });
  const codex = path.join(top, 'codex.cjs');
  fs.writeFileSync(
    codex,
    `const fs = require('node:fs'), path = require('node:path');
     const args = process.argv.slice(2), id = args.at(-2);
     const find = (at) => fs.readdirSync(at, { withFileTypes: true }).flatMap((one) =>
       one.isDirectory() ? find(path.join(at, one.name)) : [path.join(at, one.name)]);
     const file = find(process.env.CODEX_HOME).find((one) => one.includes(id));
     fs.writeFileSync(${JSON.stringify(path.join(top, 'given.json'))}, JSON.stringify({
       args, cwd: process.cwd(), file, text: fs.readFileSync(file, 'utf8') }));
     process.exitCode = 7;`,
  );
  const given = () =>
    JSON.parse(fs.readFileSync(path.join(top, 'given.json'), 'utf8'));
  const tern = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [TERN, '--codex', codex, ...args], {
        cwd: work,
        env: {
          ...process.env,
          CODEX_HOME: home,
          XDG_STATE_HOME: logs,
          LOCALAPPDATA: logs,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (part) => (output += part));
      child.on('close', (code) => resolve({ code, output }));
    });
  return { home, work, given, tern };
}

// Counts tokens by length. A server that drops the agent's words next to a
// tool call counts them only when nothing is called after them.
const server = ({ drops = false, context = 32768 } = {}) => ({
  ...fake.llamaCpp(
    'made-up-8b',
    { n_ctx: context, n_ctx_train: context, n_params: 8e9 },
    { supports_tools: true },
  ),
  '/v1/responses': ({ input }) => ({
    usage: {
      input_tokens: input.reduce(
        (sum, item, at) =>
          drops &&
          item.role === 'assistant' &&
          input[at + 1]?.type === 'function_call'
            ? sum
            : sum + JSON.stringify(item).length,
        0,
      ),
    },
  }),
});

const using = async (routes, job) => {
  const made = await fake.serve(routes);
  try {
    return await job(made);
  } finally {
    await made.stop();
  }
};

test('with no options it forks the newest session from this folder', (t) =>
  using(server(), async ({ url, asked }) => {
    const { home, work, given, tern } = rooms(t);
    place(home, OLD, everything(), { cwd: work });
    const file = place(home, NEW, everything(), { cwd: work, day: '06' });
    place(home, crypto.randomUUID(), [], { cwd: os.tmpdir(), day: '07' });
    place(home, crypto.randomUUID(), [], {
      cwd: work,
      day: '08',
      source: { subagent: 'review' },
    });
    const before = fs.readFileSync(file, 'utf8');
    const { code, output } = await tern('--endpoint', url);
    assert.match(output, new RegExp(`Session ${NEW}`));
    assert.equal(code, 7, output);

    const { args, cwd, file: copy, text } = given();
    assert.deepEqual(args.slice(0, 2), ['exec', 'fork']);
    assert.equal(cwd, work);
    for (const setting of [
      'model="made-up-8b"',
      `model_providers.sesh-tern.base_url="${url}/v1"`,
      'model_context_window=32768',
      'sandbox_mode="workspace-write"',
    ])
      assert.ok(args.includes(setting), setting);
    assert.match(args.at(-1), /next step/);
    assert.equal(JSON.parse(text.split('\n')[0]).payload.id, args.at(-2));

    // The original is as it was, the copy is gone, and the server saw nothing
    // of the session before Codex started.
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(fs.existsSync(copy), false);
    assert.doesNotMatch(JSON.stringify(asked), /shed|[Rr]ake/);
  }));

test('a session, a next step and options for Codex can be named', (t) =>
  using(server(), async ({ url }) => {
    const { home, work, given, tern } = rooms(t);
    place(home, OLD, everything(), { cwd: work });
    place(home, NEW, everything(), { cwd: work, day: '06' });
    const { output } = await tern(
      '0199a213',
      'Paint the shed',
      `--endpoint=${url}`,
      '--',
      '-c',
      'approval_policy="never"',
    );
    assert.match(output, new RegExp(`Session ${OLD}`));
    const { args } = given();
    assert.equal(args.at(-1), 'Paint the shed');
    assert.ok(args.includes('approval_policy="never"'));
  }));

test('a dry run starts nothing and sends nothing', (t) =>
  using(server(), async ({ url, asked }) => {
    const { home, work, given, tern } = rooms(t);
    place(home, OLD, everything(), { cwd: work });
    const { code, output } = await tern('--dry-run', '--endpoint', url);
    assert.equal(code, 0, output);
    assert.match(output, /exec fork/);
    assert.throws(given);
    assert.equal(
      asked.some(({ body }) => body),
      false,
    );
  }));

test('words that a server drops go into the tool results', (t) =>
  using(server({ drops: true }), async ({ url }) => {
    const { home, work, given, tern } = rooms(t);
    place(home, OLD, everything(), { cwd: work });
    const { output } = await tern('--endpoint', url);
    assert.match(output, /drops what an agent says/);
    const items = given()
      .text.trim()
      .split('\n')
      .map((one) => JSON.parse(one).payload);
    assert.match(
      items.find((item) => item.call_id === 'c1' && item.output).output,
      /Rakes go left.*\nDone/,
    );
    assert.equal(
      items.filter((item) => /Rakes/.test(JSON.stringify(item))).length,
      1,
    );
    assert.ok(items.some((item) => /is tidy/.test(JSON.stringify(item))));
  }));

test('a model is loaded only when somebody says so', (t) => {
  const { '/v1/responses': respond } = server();
  return using(
    fake.studio([fake.studioModel('made-up/nine')], {
      '/v1/responses': respond,
      '/api/v1/models/load': () => ({
        status: 'loaded',
        instance_id: 'nine:1',
      }),
    }),
    async ({ url, asked }) => {
      const { home, work, given, tern } = rooms(t);
      place(home, OLD, everything(), { cwd: work });
      const posts = () => asked.filter(({ body }) => body).length;
      const refused = await tern('--endpoint', url);
      assert.equal(refused.code, 1);
      assert.match(refused.output, /sesh-tern --model "made-up\/nine"/);
      assert.equal(posts(), 0);
      assert.throws(given);
      const { output } = await tern('--load', '--endpoint', url);
      assert.match(output, /Loading made-up\/nine/);
      assert.ok(given().args.includes('model="nine:1"'), output);
    },
  );
});

// Answers as Qwen 3.5's chat template does. heard: what got through.
function strict(heard = []) {
  const { '/v1/responses': respond, ...rest } = server();
  return {
    ...rest,
    '/v1/responses': (body, response) => {
      const late = body.input.some(({ role }) =>
        ['developer', 'system'].includes(role),
      );
      if (!late) {
        heard.push(body);
        return respond(body, response);
      }
      response.writeHead(500);
      response.end('{"error":{"message":"System message must be first"}}');
      return undefined;
    },
  };
}
const baseUrl = ({ args }) =>
  JSON.parse(args.find((one) => /\.base_url=/.test(one)).split('base_url=')[1]);

test('a relay is used only where late instructions are refused', async (t) => {
  const { home, work, given, tern } = rooms(t);
  place(home, OLD, everything(), { cwd: work });
  await using(server(), async ({ url }) => {
    await tern('--endpoint', url);
    assert.equal(baseUrl(given()), `${url}/v1`);
  });
  await using(strict(), async ({ url }) => {
    const { output } = await tern('--endpoint', url);
    assert.match(output, /refuses instructions after the start/);
    const base = baseUrl(given());
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}\/v1$/);
    assert.notEqual(new URL(base).port, new URL(url).port);
    // It ends with Codex.
    await assert.rejects(fetch(`${base}/models`));
  });
});

test('late instructions get through the relay, whoever added them', async () => {
  const heard = [];
  await using(strict(heard), async ({ url }) => {
    const relay = await startRelay(url);
    const post = (address, body) =>
      fetch(`${address}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const input = [
      said('developer', 'Permissions'),
      said('user', 'Tidy the shed'),
      { type: 'function_call', call_id: 'a', name: 'ls', arguments: '{}' },
      { type: 'function_call_output', call_id: 'a', output: 'rake' },
      { type: 'message', role: 'system', content: 'From a hook' },
    ];
    try {
      const body = { model: 'made-up-8b', instructions: 'Be kind', input };
      assert.equal((await post(url, body)).status, 500);
      assert.equal((await post(relay.url, body)).status, 200);
      const [{ instructions, input: got }] = heard;
      assert.equal(instructions, 'Be kind');
      assert.deepEqual(got.slice(1, 4), input.slice(1, 4));
      assert.deepEqual(
        [got[0], got[4]].map(({ role, content }) => [role, content[0].text]),
        [
          ['user', '<instructions>\nPermissions\n</instructions>'],
          ['user', '<instructions>\nFrom a hook\n</instructions>'],
        ],
      );
      const models = await fetch(`${relay.url}/v1/models`);
      assert.equal((await models.json()).object, 'list');
      // Nobody else on this machine can guess the address.
      const { origin } = new URL(relay.url);
      assert.equal((await fetch(`${origin}/v1/models`)).status, 404);
    } finally {
      relay.stop();
    }
  });
});

test('read-only reaches Codex, and the model is told', (t) =>
  using(server(), async ({ url }) => {
    const { home, work, given, tern } = rooms(t);
    place(home, OLD, everything(), { cwd: work });
    await tern('--read-only', 'Look around', '--endpoint', url);
    const { args } = given();
    assert.ok(args.includes('sandbox_mode="read-only"'));
    assert.ok(!args.includes('sandbox_mode="workspace-write"'));
    assert.match(args.at(-1), /^Look around\n\nCommands can read files/);
  }));

test('a server that Codex cannot use is refused before Codex starts', (t) =>
  using({ ...server(), '/v1/responses': undefined }, async ({ url }) => {
    const { home, work, given, tern } = rooms(t);
    place(home, OLD, everything(), { cwd: work });
    const { code, output } = await tern('--endpoint', url);
    assert.equal(code, 1);
    assert.match(output, /no \/v1\/responses/);
    assert.throws(given);
  }));

test('the copy holds only what any model can read', (t) => {
  const { home, work } = rooms(t);
  const session = readSession(place(home, OLD, everything(), { cwd: work }));
  const { lines, fits } = makeCopy(session, {
    id: NEW,
    room: 1e6,
    wordsReach: true,
  });
  assert.equal(fits, true);
  assert.doesNotMatch(
    JSON.stringify(lines),
    /sealed|encrypted|Old permissions|environment_context|made-up|token_count/,
  );
  const items = lines
    .filter(({ type }) => type === 'response_item')
    .map(({ payload }) => payload);
  assert.deepEqual(
    items.map((item) => item.role || item.type),
    [
      'user',
      'assistant',
      'function_call',
      'function_call_output',
      'function_call',
      'function_call_output',
      'assistant',
    ],
  );
  assert.deepEqual(JSON.parse(items[2].arguments), {
    input: '*** Begin Patch',
  });
  assert.equal(items[4].name, 'mcp__shed__look');
  assert.equal(items[5].output[1].text, '(A picture was here.)');
  assert.deepEqual(session.dropped, {
    'sealed or private thoughts': 1,
    'web search call records': 1,
  });
});

test('a session that is too long starts at its last readable summary', (t) => {
  const { home, work } = rooms(t);
  const long = [
    record(said('user', 'First part')),
    line('compacted', {
      message: 'Summary one',
      replacement_history: [said('user', 'First part'), said('user', 'Sum')],
    }),
    record(said('user', 'Second part')),
    line('compacted', {
      message: '',
      replacement_history: [{ type: 'compaction', encrypted_content: 'no' }],
    }),
    record(said('user', 'Third part')),
  ];
  const session = readSession(place(home, OLD, long, { cwd: work }));
  const small = { id: NEW, room: 1, wordsReach: true };
  const { fits, lines } = makeCopy(session, small);
  assert.equal(fits, false);
  assert.deepEqual(
    lines.map(({ type }) => type),
    ['session_meta', 'compacted', 'response_item', 'response_item'],
  );
  // With room for all of it, no summary is needed.
  const whole = makeCopy(session, { ...small, room: 1e6 }).lines;
  assert.equal(whole.length, 4);
  assert.doesNotMatch(JSON.stringify(whole), /Sum/);
});

test('a fork that is stored as a pointer to another log is read whole', (t) => {
  const { home, work } = rooms(t);
  const parent = place(
    home,
    OLD,
    ['One', 'Two', 'Three'].map((text) => record(said('user', text))),
    { cwd: work },
  );
  const bytes = fs.readFileSync(parent, 'utf8');
  const end = bytes.split('\n').slice(0, 3).join('\n').length + 1;
  const fork = place(home, NEW, [record(said('user', 'Four'))], {
    cwd: work,
    day: '06',
    history_base: { thread_id: OLD, end_byte_offset: end },
  });
  const text = JSON.stringify(readSession(fork, home).whole);
  assert.match(text, /One.*Two.*Four/);
  assert.doesNotMatch(text, /Three/);
});

test(
  'packed logs are read too',
  { skip: !zlib.zstdCompressSync && 'this Node has no zstd' },
  (t) => {
    const { home, work } = rooms(t);
    const file = place(home, OLD, everything(), { cwd: work });
    fs.writeFileSync(
      `${file}.zst`,
      zlib.zstdCompressSync(fs.readFileSync(file)),
    );
    fs.rmSync(file);
    const found = findSession(undefined, work, home);
    assert.equal(found, `${file}.zst`);
    assert.equal(readSession(found, home).meta.id, OLD);
  },
);

test('a session that is not from Codex is refused', (t) => {
  const { home } = rooms(t);
  const file = path.join(home, 'other.jsonl');
  fs.writeFileSync(file, '{"type":"user","message":{"content":"Hi"}}\n');
  assert.throws(() => readSession(file, home), /isn't a Codex session/);
});
