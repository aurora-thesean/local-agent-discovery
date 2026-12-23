const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const atif = require('../lib/atif.cjs');
const { detect, readers } = require('../lib/read.cjs');
const { buildContext, estimateTokens } = require('../lib/context.cjs');
const { makeSession, toCodex } = require('../benchmark/make-sessions.cjs');

const BIN = path.join(__dirname, '../bin/sesh-tern.cjs');
const OWN = atif.NAMESPACE;

// Speeds that the tests measure stay out of the real notes.
const notes = fs.mkdtempSync(path.join(os.tmpdir(), 'tern-notes-'));
process.env.MODEL_HOUND_HOME = notes;
after(() => fs.rmSync(notes, { recursive: true, force: true }));

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tern-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function save(t, records) {
  const file = path.join(folder(t), 'session.jsonl');
  const text =
    typeof records === 'string'
      ? records
      : records.map((record) => JSON.stringify(record)).join('\n');
  fs.writeFileSync(file, text);
  return file;
}

async function toDoc(file) {
  return atif.fromSession(await readers[await detect(file)](file));
}

function run(...args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], (error, stdout, stderr) =>
      resolve({ code: error?.code || 0, stdout, stderr }),
    );
  });
}

const madeUp = (t, encrypted) =>
  save(t, toCodex(makeSession(1), ['one', 'two', 'three'], { encrypted }));

const item = (payload) => ({ type: 'response_item', payload });
const says = (role, text) =>
  item({ type: 'message', role, content: [{ type: 'input_text', text }] });

// ---- Codex ----

test('Codex compactions keep their place, range and summary', async (t) => {
  const doc = await toDoc(madeUp(t, false));
  const { steps } = doc.trajectories[0];
  assert.deepEqual(
    steps.map((step) => step.step_id),
    steps.map((_, index) => index + 1),
  );
  const compactions = steps.filter((step) => step.compaction);
  assert.deepEqual(
    compactions.map((step) => step.compaction.summary),
    ['one', 'two', 'three'],
  );
  // Each range starts at the compaction before it and ends just before itself.
  assert.deepEqual(
    compactions.map(({ compaction }) => compaction.step_id_start),
    [1, compactions[0].step_id, compactions[1].step_id],
  );
  for (const { step_id, compaction } of compactions)
    assert.equal(compaction.step_id_end, step_id - 1);
});

test('an encrypted summary is reported, never invented', async (t) => {
  const doc = await toDoc(madeUp(t, true));
  const { trajectory, steps } = doc.trajectories[0];
  for (const { compaction } of steps.filter((step) => step.compaction)) {
    assert.equal(compaction.summary, undefined);
    assert.equal(compaction.extensions[OWN].summary_state, 'encrypted');
    assert.ok(compaction.extensions[OWN].kept_step_ids.length > 0);
  }
  assert.deepEqual(trajectory.extensions[OWN].not_carried, {
    'encrypted summaries': 3,
  });
});

test('a Codex call and its result share one action, and reused ids stay apart', async (t) => {
  const call = item({
    type: 'function_call',
    name: 'exec_command',
    call_id: 'c1',
    arguments: '{"cmd":"ls"}',
  });
  const result = (output) =>
    item({ type: 'function_call_output', call_id: 'c1', output });
  const doc = await toDoc(
    save(t, [
      { type: 'session_meta', payload: { id: 's' } },
      call,
      result('first'),
      call,
      result([{ type: 'input_text', text: 'second' }]),
      item({ type: 'reasoning', summary: [], encrypted_content: 'x' }),
      item({ type: 'something_new' }),
    ]),
  );
  const { trajectory, steps } = doc.trajectories[0];
  assert.deepEqual(
    steps.flatMap((step) =>
      step.actions.map((action) => [
        action.action_id,
        action.arguments.cmd,
        action.output[0].text,
      ]),
    ),
    [
      ['c1', 'ls', 'first'],
      ['c1#2', 'ls', 'second'],
    ],
  );
  assert.deepEqual(trajectory.extensions[OWN].not_carried, {
    'encrypted reasoning items': 1,
    'other records (something_new)': 1,
  });
});

test('turns that Codex rolled back are left out and counted', async (t) => {
  const doc = await toDoc(
    save(t, [
      { type: 'session_meta', payload: { id: 's' } },
      says('user', 'keep this'),
      says('assistant', 'done'),
      says('user', 'drop this'),
      says('assistant', 'dropped too'),
      {
        type: 'event_msg',
        payload: { type: 'thread_rolled_back', num_turns: 1 },
      },
      says('user', 'and go on'),
    ]),
  );
  const { trajectory, steps } = doc.trajectories[0];
  assert.deepEqual(
    steps.map((step) => step.content[0].text),
    ['keep this', 'done', 'and go on'],
  );
  assert.equal(trajectory.extensions[OWN].not_carried['rolled-back turns'], 1);
});

test('context that Codex adds is told apart from what the user wrote', async (t) => {
  const doc = await toDoc(
    save(t, [
      { type: 'session_meta', payload: { id: 's' } },
      says('user', '<environment_context>\n<cwd>/w</cwd>'),
      says('user', '# AGENTS.md instructions for /w'),
      says('user', '<div>why is this red?</div>'),
    ]),
  );
  assert.deepEqual(
    doc.trajectories[0].steps.map((step) => step.source),
    ['system', 'system', 'user'],
  );
});

// ---- Claude Code ----

const claude = (type, uuid, parentUuid, content, extra = {}) => ({
  type,
  uuid,
  parentUuid,
  sessionId: 'cc',
  message: { role: type, content, ...extra.message },
  ...extra.record,
});

test('a Claude Code boundary and its summary become one compaction', async (t) => {
  const doc = await toDoc(
    save(t, [
      claude('user', 'u1', null, 'start'),
      claude('assistant', 'a1', 'u1', [{ type: 'text', text: 'working' }]),
      {
        type: 'system',
        subtype: 'compact_boundary',
        uuid: 'b1',
        parentUuid: null,
        logicalParentUuid: 'a1',
        content: 'Conversation compacted',
        compactMetadata: { trigger: 'manual', preTokens: 900 },
      },
      claude('user', 'u2', 'b1', 'what happened so far', {
        record: { isCompactSummary: true },
      }),
      claude('user', 'u3', 'u2', 'go on'),
    ]),
  );
  const { steps } = doc.trajectories[0];
  assert.equal(steps.length, 4);
  const { compaction } = steps[2];
  assert.equal(compaction.summary, 'what happened so far');
  assert.equal(compaction.trigger, 'manual');
  assert.equal(compaction.tokens_before, 900);
  assert.equal(steps[3].content[0].text, 'go on');
});

test('Claude Code: parallel calls stay, abandoned branches go', async (t) => {
  const use = (id) => ({ type: 'tool_use', id, name: 'Bash', input: {} });
  const result = (id) => [
    { type: 'tool_result', tool_use_id: id, content: `out ${id}` },
  ];
  const slice = { message: { id: 'm1' } };
  const doc = await toDoc(
    save(t, [
      claude('user', 'u1', null, 'start'),
      claude('assistant', 'a1', 'u1', [use('t1')], slice),
      claude('assistant', 'a2', 'a1', [use('t2')], slice),
      claude('user', 'r1', 'a1', result('t1')),
      claude('user', 'r2', 'a2', result('t2')),
      claude('user', 'x1', 'r2', 'a question taken back'),
      // Claude Code puts records like this one between two messages.
      { type: 'attachment', uuid: 'f1', parentUuid: 'r2', sessionId: 'cc' },
      claude('user', 'u2', 'f1', 'the question that stayed'),
    ]),
  );
  const { trajectory, steps } = doc.trajectories[0];
  assert.equal(steps.length, 3);
  assert.deepEqual(
    steps[1].actions.map((action) => action.output[0].text),
    ['out t1', 'out t2'],
  );
  assert.equal(steps[2].content[0].text, 'the question that stayed');
  assert.deepEqual(trajectory.extensions[OWN].not_carried, {
    'messages on abandoned branches': 1,
  });
});

test('a session repaired by sesh-nautilus keeps its boundaries', async (t) => {
  const {
    ClaudeBoundaryInserter,
  } = require('../../sesh-nautilus/lib/boundary-reconstruction.cjs');
  const at = (second) => ({ timestamp: `2026-01-01T00:00:0${second}Z` });
  const flat = save(t, [
    claude('user', 'u1', null, 'start', { record: at(1) }),
    claude('user', 'u2', 'u1', 'go on', { record: at(3) }),
  ]);
  const repaired = `${flat}.repaired`;
  await new ClaudeBoundaryInserter().insertBoundaries(
    flat,
    [
      {
        ...at(2),
        opaqueCount: 1,
        readableMessages: [
          { role: 'user', text: 'start' },
          { role: 'developer', text: 'house style\n\nshort lines' },
        ],
      },
    ],
    repaired,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  const { trajectory, steps } = (await toDoc(repaired)).trajectories[0];
  assert.equal(steps.length, 3);
  const own = steps[1].compaction.extensions[OWN];
  assert.equal(own.summary_state, 'encrypted');
  assert.deepEqual(own.kept_step_ids, [1]);
  assert.deepEqual(own.kept_text, [
    { role: 'developer', text: 'house style\n\nshort lines' },
  ]);
  assert.deepEqual(trajectory.extensions[OWN].not_carried, {
    'encrypted summaries': 1,
  });
});

// ---- Context ----

test('context stays within budget and says what it left out', async (t) => {
  const doc = await toDoc(madeUp(t, true));
  for (const budget of [600, 1500, 4000])
    for (const lineage of [true, false]) {
      const { messages, report } = buildContext(doc, {
        budget,
        prompt: 'go',
        lineage,
      });
      const size = messages.reduce(
        (sum, message) => sum + estimateTokens(message.content),
        0,
      );
      assert.ok(size <= budget, `${size} is over ${budget}`);
      assert.ok(report.steps_included <= report.steps_total);
      assert.equal(messages.at(-1).content.endsWith('go'), true);
      const roles = messages.map((message) => message.role);
      const talk = roles.filter((role) => role !== 'system');
      assert.equal(talk[0], 'user');
      assert.ok(talk.every((role, index) => role !== talk[index - 1]));
    }
});

test('context opens with the newest readable summary', async (t) => {
  const doc = await toDoc(madeUp(t, false));
  const { messages, report } = buildContext(doc, {
    budget: 3000,
    prompt: 'go',
  });
  assert.match(messages[0].content, /written by that agent:\nthree/);
  assert.doesNotMatch(messages[0].content, /not readable/);
  assert.equal(report.summary, 'readable');
});

// ---- The command, against a stand-in server ----

test('rebuild, continue and continue again, keeping the chain', async (t) => {
  const asked = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      if (request.method === 'GET')
        return response.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'open-model', owned_by: 'vllm', max_model_len: 8192 },
              { id: 'bge-embed', owned_by: 'vllm', max_model_len: 512 },
            ],
          }),
        );
      asked.push({ url: request.url, ...JSON.parse(body) });
      const content = `<think>hm</think>\n\nreply ${asked.length}`;
      response.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const dir = folder(t);
  const source = madeUp(t, true);
  const before = fs.readFileSync(source);
  const via = ['--endpoint', `http://127.0.0.1:${server.address().port}/v1`];
  const out = (name) => path.join(dir, name);

  const rebuilt = await run('rebuild', source, '-o', out('1'), ...via);
  assert.equal(rebuilt.code, 0, rebuilt.stderr);
  // It chose the model itself, and said so.
  assert.match(rebuilt.stderr, /Picked open-model on vLLM/);
  assert.equal(asked[0].model, 'open-model');
  assert.equal(asked.length, 3);
  assert.equal(asked[0].url, '/v1/chat/completions');
  assert.match(asked[1].messages[0].content, /Summary so far:\nreply 1/);

  const first = await run('continue', out('1'), '-o', out('2'), ...via);
  assert.equal(first.stdout.trim(), 'reply 4');
  assert.match(
    asked[3].messages[0].content,
    /written afterwards by open-model:\nreply 3/,
  );

  const second = await run('continue', out('2'), '-o', out('3'), ...via);
  assert.equal(second.code, 0, second.stderr);
  // The second reply can see the first one.
  assert.match(JSON.stringify(asked[4].messages), /reply 4/);
  const doc = atif.parse(fs.readFileSync(out('3'), 'utf8'));
  assert.deepEqual(
    doc.trajectories.map((entry) => [
      entry.id,
      entry.trajectory.parent_trajectory_id,
    ]),
    [
      ['made-up-001', undefined],
      ['made-up-001#open-1', 'made-up-001'],
      ['made-up-001#open-2', 'made-up-001#open-1'],
    ],
  );
  assert.deepEqual(fs.readFileSync(source), before);
});

test('the command never replaces a file and explains what it needs', async (t) => {
  const source = madeUp(t, true);
  const taken = path.join(folder(t), 'taken');
  fs.writeFileSync(taken, 'mine');
  const clash = await run('export', source, '--out', taken);
  assert.equal(clash.code, 1);
  assert.match(clash.stderr, /already exists/);
  assert.equal(fs.readFileSync(taken, 'utf8'), 'mine');
  assert.match((await run('export', source)).stderr, /needs --out/);
  const other = save(t, [{ hello: 'world' }]);
  assert.match((await run('show', other)).stderr, /isn't a Codex/);
});
