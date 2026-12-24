// Works out from the session files themselves what would otherwise have to be
// typed: which harness a file is from, and which original it was made from.
const fs = require('fs');
const os = require('os');
const path = require('path');

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

// The records at the start of a file, up to a size.
function opening(file, limit = 4 * 1024 * 1024) {
  const handle = fs.openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(Math.min(limit, fs.fstatSync(handle).size));
    fs.readSync(handle, bytes, 0, bytes.length, 0);
    return bytes.toString('utf8').split('\n').map(parse).filter(Boolean);
  } finally {
    fs.closeSync(handle);
  }
}

function harnessOf(file) {
  const records = opening(file);
  if (records[0]?.type === 'session_meta') return 'codex';
  return records.some((record) => record.sessionId) ? 'claude-code' : null;
}

function codexLogs(folder) {
  let entries = [];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    // Codex was never used here.
  }
  return entries.flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return codexLogs(full);
    return /^rollout-.*\.jsonl$/.test(entry.name) ? [full] : [];
  });
}

// A converted session keeps the time of each message, to the millisecond. The
// original is the log that has the same moments in it.
function findSource(target) {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const root = path.join(
    process.env.CODEX_HOME || path.join(home, '.codex'),
    'sessions',
  );
  const moments = [
    ...new Set(
      opening(target)
        .map((record) => record.timestamp)
        .filter(Boolean),
    ),
  ].slice(0, 50);
  const named = (given) => `Name it: sesh-nautilus ${target} ${given}`;
  if (moments.length < 3)
    throw new Error(
      `${target} holds too few times to find its original by. ${named('<original>')}`,
    );
  const matches = codexLogs(root)
    .map((file) => {
      const own = new Set(opening(file).map((record) => record.timestamp));
      return { file, shared: moments.filter((one) => own.has(one)).length };
    })
    .filter(({ shared }) => shared > moments.length / 2)
    .sort((a, b) => b.shared - a.shared);
  if (!matches.length)
    throw new Error(
      `No Codex session under ${root} has the same moments as ${target}. ${named('<original>')}`,
    );
  // A fork repeats the moments of the session it came from.
  if (matches[1]?.shared === matches[0].shared)
    throw new Error(
      `More than one Codex session fits:\n${matches
        .filter(({ shared }) => shared === matches[0].shared)
        .map(({ file }) => `  ${file}`)
        .join('\n')}\n${named('<one of these>')}`,
    );
  return matches[0].file;
}

function freeName(target) {
  const base = target.replace(/\.jsonl$/, '');
  for (let n = 1; ; n++) {
    const name = `${base}.chambered${n > 1 ? `-${n}` : ''}.jsonl`;
    if (!fs.existsSync(name)) return name;
  }
}

module.exports = { findSource, freeName, harnessOf };
