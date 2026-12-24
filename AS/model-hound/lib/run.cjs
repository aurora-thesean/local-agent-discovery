// Runs one of the system's own small programs. MODEL_HOUND_TIMINGS=1 shows how
// long each took and whether it answered.
const { execFile } = require('node:child_process');
const path = require('node:path');

// Another program of the same name can come first in a shell like Git Bash.
const locate = (program) =>
  process.platform === 'win32'
    ? path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        `${program}.exe`,
      )
    : program;

const run = (program, args) =>
  new Promise((resolve) => {
    const started = performance.now();
    execFile(
      locate(program),
      args,
      { timeout: 20000, windowsHide: true },
      (error, output) => {
        note(
          `${program} ${args.join(' ')}`,
          started,
          error ? `failed: ${error.code || error.signal}` : 'answered',
        );
        resolve(output || '');
      },
    );
  });

function note(what, started, more = '') {
  if (process.env.MODEL_HOUND_TIMINGS)
    console.error(
      `  ${String(Math.round(performance.now() - started)).padStart(6)} ms  ${what}${more && `  ${more}`}`,
    );
}

module.exports = { note, run };
