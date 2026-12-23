const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionDelivery } = require('../lib/session-delivery.js');

const delivery = (storageRoot) =>
  createSessionDelivery('claude-code', { storageRoot });

test('a POSIX folder maps to the name Claude Code uses', () => {
  assert.equal(
    path.basename(delivery('/root').computeDestinationDir('/home/user')),
    '-home-user',
  );
});

test('a Windows folder keeps the name recorded on 2026-09-19', () => {
  assert.equal(
    path.basename(delivery('/root').computeDestinationDir('C:\\work\\app')),
    '-C--work-app',
  );
});

test('deliver writes one copy and leaves the source alone', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stork-'));
  try {
    const source = path.join(root, 'in.jsonl');
    fs.writeFileSync(source, '{"type":"user"}\n');
    const out = await delivery(path.join(root, 'projects')).deliver(
      source,
      '/home/user',
      'abc',
    );
    assert.equal(out, path.join(root, 'projects', '-home-user', 'abc.jsonl'));
    assert.equal(
      fs.readFileSync(out, 'utf8'),
      fs.readFileSync(source, 'utf8'),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
