// Checks the benchmark's coding jobs themselves: each can be finished, and
// none can be finished without its rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { TASKS, makeTaskSession } = require('../benchmark/tasks.cjs');
const { startWatcher } = require('../benchmark/harness.cjs');
const { transcript } = require('../benchmark/make-sessions.cjs');
const { gradeCode } = require('../benchmark/grade-code.cjs');

const [major, minor] = process.versions.node.split('.').map(Number);
const sandbox = major > 22 || (major === 22 && minor >= 13);

const withRules = {
  slugs: `exports.makeSlug = (t) => (t.toLowerCase().match(/[a-z0-9]+/g) || ['untitled']).join('_').slice(0, 24);`,
  amounts: `exports.formatAmount = (c) => {
    const [a, b] = (Math.abs(c) / 100).toFixed(2).split('.');
    const s = a.replace(/\\B(?=(\\d{3})+$)/g, "'") + '.' + b;
    return (c < 0 ? '(' + s + ')' : s) + ' EUR'; };`,
  retries: `exports.delayFor = (n) => (n > 6 ? null : Math.min(5000, 400 * 2 ** (n - 1)));`,
  rows: `exports.toRow = (f) => f.map((v) => v == null ? '\\\\N' : /["\\r\\n;]/.test(v) ? '"' + String(v).replaceAll('"', '""') + '"' : v).join(';') + '\\r\\n';`,
  ranges: `exports.parseRange = (t) => {
    const out = [];
    for (const part of t.split(',')) {
      const m = part.trim().match(/^(\\d+)(?:-(\\d+))?$/);
      if (!m) throw new RangeError('bad range');
      for (let n = +m[1]; n <= +(m[2] || m[1]); n++) out.push(n);
    }
    if (out.length > 250) throw new Error('too many');
    return out.sort((a, b) => b - a); };`,
  keys: `exports.cacheKey = (p, q) => 'v3:' + p + '?' + Object.keys(q).filter((k) => k !== 'utm_source').sort().map((k) => k + '=' + q[k]).join('&');`,
  slots: `exports.nextSlot = (m) => m > 1020 ? -1 : Math.max(500, Math.ceil(m / 20) * 20);`,
  logs: `exports.logLine = (l, m, d) => [l.toUpperCase().padEnd(7), m, JSON.stringify('apiToken' in d ? { ...d, apiToken: '[hidden]' } : d)].join(' :: ');`,
};

const withoutRules = {
  slugs: `exports.makeSlug = (t) => (t.toLowerCase().match(/[a-z0-9]+/g) || []).join('-');`,
  amounts: `exports.formatAmount = (c) => '€' + (c / 100).toFixed(2);`,
  retries: `exports.delayFor = (n) => 1000 * 2 ** (n - 1);`,
  rows: `exports.toRow = (f) => f.map((v) => /[",]/.test(v) ? '"' + String(v).replaceAll('"', '""') + '"' : v).join(',');`,
  ranges: `exports.parseRange = (t) => t.split(',').flatMap((p) => { const [a, b = a] = p.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); });`,
  keys: `exports.cacheKey = (p, q) => p + '?' + new URLSearchParams(q);`,
  slots: `exports.nextSlot = (m) => Math.ceil(m / 30) * 30;`,
  logs: `exports.logLine = (l, m, d) => '[' + l + '] ' + m + ' ' + JSON.stringify(d);`,
};

for (const task of TASKS) {
  test(
    `${task.id}: can be finished with its rules and not without`,
    { skip: !sandbox },
    () => {
      const good = gradeCode(task, '```js\n' + withRules[task.id] + '\n```');
      assert.deepEqual(
        [good.error, good.errors, good.done],
        [undefined, {}, true],
      );
      const plain = gradeCode(task, withoutRules[task.id]);
      assert.equal(plain.done, false);
      assert.ok(Object.values(plain.rules).filter(Boolean).length <= 1);
    },
  );

  test(`${task.id}: every rule is in the session before the last window`, () => {
    const windows = makeTaskSession(task).windows.map(transcript);
    assert.ok(windows[0].includes(task.stated.say));
    assert.ok(windows[0].includes(task.changed.first));
    assert.ok(windows[1].includes(task.settled.say));
    assert.ok(windows[2].includes(task.changed.then));
    assert.ok(!windows[3].includes(task.changed.then));
  });
}

test(
  'code that hangs or breaks is graded, not trusted',
  { skip: !sandbox },
  () => {
    const [task] = TASKS;
    assert.equal(gradeCode(task, 'while (true) {}').runs, false);
    assert.match(gradeCode(task, 'const = 1').error, /SyntaxError/);
    const nosy = `require('fs').writeFileSync('/tmp/tern-escaped', 'x')`;
    assert.match(gradeCode(task, nosy).error, /Error/);
    assert.equal(require('node:fs').existsSync('/tmp/tern-escaped'), false);
  },
);

test('the watcher reads times and counts from both kinds of stream', async () => {
  const streams = {
    '/v1/responses': [
      { type: 'response.output_text.delta', delta: 'Hi' },
      {
        type: 'response.completed',
        response: {
          usage: {
            input_tokens: 9,
            input_tokens_details: { cached_tokens: 4 },
            output_tokens: 2,
          },
        },
      },
    ],
    '/v1/chat/completions': [
      { choices: [{ delta: { role: 'assistant', content: null } }] },
      { choices: [{ delta: { content: 'Hi' } }] },
      { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } },
    ],
  };
  const server = http.createServer((request, response) =>
    response.end(
      streams[request.url]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
    ),
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const watcher = await startWatcher(
    `http://127.0.0.1:${server.address().port}`,
  );
  try {
    for (const name of Object.keys(streams)) {
      const url = `http://127.0.0.1:${watcher.port}${name}`;
      await (await fetch(url, { method: 'POST', body: '{}' })).text();
      const call = watcher.calls.at(-1);
      assert.deepEqual([call.read, call.written], [9, 2], name);
      assert.ok(call.first >= 0, name);
    }
    assert.equal(watcher.calls[0].kept, 4);
  } finally {
    watcher.stop();
    server.closeAllConnections();
    server.close();
  }
});
