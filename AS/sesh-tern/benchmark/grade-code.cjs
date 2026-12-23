// Runs a module that a model wrote against a job's tests, in a Node process
// that can't write files, start programs or see this process's environment.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rulesOf } = require('./tasks.cjs');

// The last code block is the answer. Without one, the whole reply is tried.
function codeIn(reply) {
  const blocks = [...reply.matchAll(/```[a-zA-Z]*\n([\s\S]*?)(?:```|$)/g)];
  return blocks.length ? blocks.at(-1)[1] : reply;
}

function gradeCode(task, reply) {
  const folder = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'tern-code-')),
  );
  const checks = [...task.core, ...rulesOf(task).map((rule) => rule.test)];
  try {
    fs.writeFileSync(path.join(folder, 'package.json'), '{}');
    fs.writeFileSync(path.join(folder, 'module.js'), codeIn(reply));
    fs.writeFileSync(
      path.join(folder, 'check.js'),
      `const eq = (got, want) => { if (got !== want) throw new Error('got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); };
const ok = (value) => { if (!value) throw new Error('not as asked'); };
const m = require('./module.js');
const results = [${checks.map((check) => `() => { ${check} }`).join(',\n')}].map((run) => {
  try { run(); return null; } catch (error) { return String(error && error.message || error).slice(0, 200); }
});
console.log('\\nRESULT ' + JSON.stringify(results));`,
    );
    const run = spawnSync(
      process.execPath,
      [
        '--permission',
        `--allow-fs-read=${folder}`,
        path.join(folder, 'check.js'),
      ],
      { cwd: folder, env: {}, encoding: 'utf8', timeout: 10000 },
    );
    const line = run.stdout?.match(/\nRESULT (.*)\n/)?.[1];
    if (!line) {
      const error = run.error
        ? 'it ran for more than 10 seconds'
        : run.stderr.match(/^\w*Error.*$/m)?.[0] || 'it stopped early';
      return { runs: false, error: error.slice(0, 200) };
    }
    const errors = JSON.parse(line);
    const core = errors.slice(0, task.core.length);
    const [stated, settled, changed] = errors.slice(task.core.length);
    const rules = { stated, settled, changed };
    return {
      runs: true,
      core: core.every((error) => error === null),
      rules: Object.fromEntries(
        Object.entries(rules).map(([name, error]) => [name, error === null]),
      ),
      done: errors.every((error) => error === null),
      error: core.find(Boolean),
      errors: Object.fromEntries(
        Object.entries(rules).filter(([, error]) => error),
      ),
    };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

module.exports = { codeIn, gradeCode };
