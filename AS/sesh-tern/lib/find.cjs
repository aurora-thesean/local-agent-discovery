// Finds a Codex session: the one named, or the newest one from this folder.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

const codexHome = () =>
  process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

// Codex packs older logs with zstd, which Node can read from 22.15 on.
function readLog(file) {
  const bytes = fs.readFileSync(file);
  if (!file.endsWith('.zst')) return bytes;
  if (!zlib.zstdDecompressSync)
    throw new Error(`${file} is packed. Node 22.15 or newer can read it`);
  return zlib.zstdDecompressSync(bytes);
}

// Newest first, by the date in the name. The folders are dates too.
function* logs(home) {
  const walk = function* (folder) {
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? 1 : -1))) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) yield* walk(full);
      else if (/^rollout-.*\.jsonl(\.zst)?$/.test(entry.name)) yield full;
    }
  };
  yield* walk(path.join(home, 'sessions'));
  yield* walk(path.join(home, 'archived_sessions'));
}

function firstLine(file) {
  try {
    if (file.endsWith('.zst'))
      return JSON.parse(readLog(file).toString().split('\n', 1)[0]);
    const handle = fs.openSync(file, 'r');
    try {
      // The first line holds the agent's instructions, so it can be long.
      let text = '';
      const part = Buffer.alloc(65536);
      for (let size; (size = fs.readSync(handle, part)) > 0;) {
        text += part.toString('latin1', 0, size);
        if (text.includes('\n')) break;
      }
      return JSON.parse(
        Buffer.from(text.split('\n', 1)[0], 'latin1').toString(),
      );
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return null;
  }
}

const same = (a, b) => {
  const plain = (given) => {
    // Codex on Windows writes some folders with this in front.
    const folder = given.replace(/^\\\\\?\\(UNC\\)?/, (_, share) =>
      share ? '\\\\' : '',
    );
    try {
      return fs.realpathSync.native(folder);
    } catch {
      return path.resolve(folder);
    }
  };
  const [one, two] = [plain(a), plain(b)];
  return process.platform === 'win32'
    ? one.toLowerCase() === two.toLowerCase()
    : one === two;
};

// Subagents have logs of their own, and those aren't what the user means.
const isMain = (meta) =>
  typeof meta?.source !== 'object' && meta?.thread_source !== 'subagent';

function findSession(named, folder, home = codexHome()) {
  if (named && fs.existsSync(named)) return path.resolve(named);
  for (const file of logs(home)) {
    if (named) {
      if (path.basename(file).includes(named.toLowerCase())) return file;
      continue;
    }
    const meta = firstLine(file)?.payload;
    if (meta?.cwd && isMain(meta) && same(meta.cwd, folder)) return file;
  }
  throw new Error(
    named
      ? `No Codex session ${named} under ${home}`
      : `No Codex session from ${folder} under ${home}. Go to the folder you worked in, or name a session. sesh-hound lists them`,
  );
}

module.exports = { UUID, codexHome, findSession, logs, readLog };
