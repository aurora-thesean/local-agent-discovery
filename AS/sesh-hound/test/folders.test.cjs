// The command itself, with a made-up home folder and made-up sessions.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOUND = path.join(__dirname, '../bin/sesh-hound.js');

function rooms(t) {
  const home = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), 'hound-')),
  );
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const folder = (...parts) => {
    const full = path.join(home, ...parts);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  const session = (cwd) => {
    const id = crypto.randomUUID();
    fs.writeFileSync(
      path.join(
        folder('.codex', 'sessions', '2026', '01', '05'),
        `rollout-2026-01-05T09-00-00-${id}.jsonl`,
      ),
      `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`,
    );
    return id;
  };
  const hound = (at, env = {}) => {
    const { stdout, stderr } = spawnSync(
      process.execPath,
      [HOUND, at, '--json', '--harness', 'codex'],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: home, USERPROFILE: home, ...env },
      },
    );
    return { found: JSON.parse(stdout), stderr };
  };
  return { home, folder, session, hound };
}
const ids = ({ found }) => found.map((one) => one.sessionId).sort();

test('a folder gets its own sessions and those below, not the ones above', (t) => {
  const { home, folder, session, hound } = rooms(t);
  const repo = folder('work', 'repo');
  const own = session(repo);
  const below = session(folder('work', 'repo', 'src'));
  session(home);
  session(folder('work'));
  session(folder('work', 'repo-two'));
  assert.deepEqual(ids(hound(repo)), [own, below].sort());
});

test('without any, the nearest folder above is shown, never the home folder', (t) => {
  const { home, folder, session, hound } = rooms(t);
  const src = folder('work', 'repo', 'src');
  session(home);
  assert.deepEqual(hound(src).found, []);
  session(folder('work'));
  const near = session(folder('work', 'repo'));
  const { found } = hound(src);
  assert.deepEqual(
    found.map(({ sessionId, above }) => [sessionId, above]),
    [[near, true]],
  );
});

test(
  'a folder written the Git Bash way is understood',
  { skip: process.platform !== 'win32' && 'only on Windows' },
  (t) => {
    const { folder, session, hound } = rooms(t);
    const repo = folder('work', 'repo');
    const own = session(repo);
    const bash = repo
      .replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)
      .replaceAll('\\', '/');
    assert.deepEqual(ids(hound(bash)), [own]);
  },
);

let sqlite;
try {
  process.removeAllListeners('warning');
  sqlite = require('node:sqlite');
} catch {
  // Node 20 doesn't have it.
}
test(
  "Codex's own list is read without the sqlite3 program",
  { skip: !sqlite && 'this Node has no sqlite' },
  (t) => {
    const { folder, hound } = rooms(t);
    const repo = folder('work', 'repo');
    folder('.codex');
    const db = new sqlite.DatabaseSync(
      path.join(folder('.codex'), 'state_5.sqlite'),
    );
    db.exec(
      'CREATE TABLE threads (id, cwd, title, agent_nickname, updated_at, archived)',
    );
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(
      'made-up',
      repo,
      'A title',
      null,
      1767600000,
      0,
    );
    db.close();
    const { found, stderr } = hound(repo, { PATH: '' });
    assert.deepEqual(
      found.map(({ sessionId, source }) => [sessionId, source]),
      [['made-up', 'sqlite']],
    );
    assert.equal(stderr, '');
  },
);
