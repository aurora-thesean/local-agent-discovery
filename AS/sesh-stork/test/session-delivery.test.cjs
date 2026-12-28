const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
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
    assert.equal(fs.readFileSync(out, 'utf8'), fs.readFileSync(source, 'utf8'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Runs the real command from inside a temporary folder that holds `app`, and
// returns the folder it delivered to next to the one Claude Code reads for app.
function deliveredFolder(typed, prepare = () => {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stork-')));
  try {
    const app = path.join(root, 'app');
    const home = path.join(root, 'home');
    fs.mkdirSync(app);
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(root, 'in.jsonl'), '{"type":"user"}\n');
    prepare(root, app);
    const run = spawnSync(
      process.execPath,
      [
        path.join(__dirname, '..', 'bin', 'sesh-stork.js'),
        '--session',
        'in.jsonl',
        '--cwd',
        typed(root, app),
        '--session-id',
        'abc',
        '--no-verify',
        '--json',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, HOME: home, USERPROFILE: home },
      },
    );
    assert.equal(run.status, 0, run.stderr);
    return {
      actual: path.dirname(JSON.parse(run.stdout).destFile),
      expected: delivery(
        path.join(home, '.claude', 'projects'),
      ).computeDestinationDir(app),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('--cwd with a trailing separator reaches the same folder', () => {
  const { actual, expected } = deliveredFolder((root, app) => app + path.sep);
  assert.equal(actual, expected);
});

test('a relative --cwd reaches the same folder', () => {
  const { actual, expected } = deliveredFolder(() => './app');
  assert.equal(actual, expected);
});

test(
  '--cwd through a symlink reaches the folder it points to',
  { skip: process.platform === 'win32' && 'needs symlink rights' },
  () => {
    const { actual, expected } = deliveredFolder(
      (root) => path.join(root, 'link'),
      (root, app) => fs.symlinkSync(app, path.join(root, 'link')),
    );
    assert.equal(actual, expected);
  },
);

test('a --cwd that does not exist yet still becomes a full path', () => {
  const { actual, expected } = deliveredFolder(
    () => './app',
    (root, app) => fs.rmdirSync(app),
  );
  assert.equal(actual, expected);
});
