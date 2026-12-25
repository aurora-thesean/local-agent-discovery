// Runs one of the system's own small programs. MODEL_HOUND_TIMINGS=1 shows how
// long each took and whether it answered.
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { readFile, writeFile } = require('./speed.cjs');

// Another program of the same name can come first in a shell like Git Bash.
const locate = (program) =>
  process.platform === 'win32' && !path.isAbsolute(program)
    ? path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        `${program}.exe`,
      )
    : program;

// Where a program took this long to answer, starting it on every run would
// make everything slow. There the answer is kept for a while, as long as this
// machine's own addresses stay the same.
const SLOW = 2000;
const KEEP = 10 * 60 * 1000;
const KEPT = 'answers.json';

const ownAddresses = () =>
  crypto
    .createHash('sha256')
    .update(
      Object.entries(os.networkInterfaces())
        .flatMap(([name, all]) =>
          all.map(({ address, mac }) => `${name} ${address} ${mac}`),
        )
        .sort()
        .join('\n'),
    )
    .digest('hex');

function recall(question) {
  const kept = readFile(KEPT)[question];
  const age = Date.now() - kept?.at;
  return kept?.here === ownAddresses() && age >= 0 && age < KEEP
    ? kept.output
    : null;
}

function keep(question, output) {
  try {
    writeFile(KEPT, {
      ...readFile(KEPT),
      [question]: { at: Date.now(), here: ownAddresses(), output },
    });
  } catch {
    // Slower next time, and nothing worse.
  }
}

// fresh: ask again, also when an answer was kept.
function run(program, args, { fresh = false, slow = SLOW } = {}) {
  const question = `${program} ${args.join(' ')}`;
  const started = performance.now();
  const kept = fresh ? null : recall(question);
  if (kept !== null) {
    note(question, started, 'answered a short while ago');
    return Promise.resolve(kept);
  }
  return new Promise((resolve) => {
    execFile(
      locate(program),
      args,
      { timeout: 20000, windowsHide: true },
      (error, output) => {
        note(
          question,
          started,
          error ? `failed: ${error.code || error.signal}` : 'answered',
        );
        if (!error && output && performance.now() - started > slow)
          keep(question, output);
        resolve(output || '');
      },
    );
  });
}

function note(what, started, more = '') {
  if (process.env.MODEL_HOUND_TIMINGS)
    console.error(
      `  ${String(Math.round(performance.now() - started)).padStart(6)} ms  ${what}${more && `  ${more}`}`,
    );
}

module.exports = { note, run };
