// Starts Codex's own fork of a session on a local model.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { request } = require('../../model-hound/lib/http.cjs');

// Codex's own tools and texts that a local model reads before anything else
// and that a coding job doesn't need.
const LEFT_OUT = ['multi_agent', 'goals', 'plugins', 'apps', 'view_image'];
const PROVIDER = 'sesh-tern';

// Codex's own instructions tell a model to edit with a tool that it only gives
// to models it knows. These name the tools that are really there.
const INSTRUCTIONS = path.join(__dirname, 'instructions.md');

// How much the model takes in, as its server has it loaded now. Ollama gives
// its own default to requests like Codex's, whatever the model could take.
async function windowOf(target) {
  if (target.kind !== 'Ollama') return target.context || null;
  const { json } = await request(`${target.url}/api/ps`);
  const running = json?.models?.find((one) => one.name === target.model);
  return running?.context_length || null;
}

// Codex's texts about permissions, modes and apps, which it sends as
// instructions after the start.
const LATER = ['permissions', 'collaboration_mode', 'apps'];

function settings({ target, model, window, laterInstructions = true }) {
  const text = JSON.stringify;
  const provider = `model_providers.${PROVIDER}`;
  return [
    `model=${text(model)}`,
    `model_provider=${text(PROVIDER)}`,
    `${provider}.name=${text(PROVIDER)}`,
    `${provider}.base_url=${text(`${target.url}/v1`)}`,
    `${provider}.wire_api="responses"`,
    // A small machine can take minutes over one reply.
    `${provider}.stream_idle_timeout_ms=1800000`,
    `model_instructions_file=${text(INSTRUCTIONS)}`,
    `model_context_window=${window}`,
    `model_auto_compact_token_limit=${Math.floor(window * 0.9)}`,
    'web_search="disabled"',
    'skills.bundled.enabled=false',
    ...LEFT_OUT.map((name) => `features.${name}=false`),
    ...(laterInstructions
      ? []
      : LATER.map((name) => `include_${name}_instructions=false`)),
  ].flatMap((setting) => ['-c', setting]);
}

// Codex looks for the session to fork by its id, among its own logs.
function putCopy(lines, id, home) {
  const now = new Date();
  const stamp = now.toISOString().slice(0, 19).replaceAll(':', '-');
  const folder = path.join(home, 'sessions', ...stamp.slice(0, 10).split('-'));
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `rollout-${stamp}-${id}.jsonl`);
  fs.writeFileSync(
    file,
    lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
    { flag: 'wx', mode: 0o600 },
  );
  return file;
}

// Where Codex is, as a command and its first arguments. npm installs it on
// Windows as a .cmd file, which can't be started without a shell, so there the
// script behind it is started instead.
function findCodex(named) {
  if (named)
    return /\.[cm]?js$/.test(named) ? [process.execPath, named] : [named];
  for (const folder of (process.env.PATH || '').split(path.delimiter)) {
    if (!folder) continue;
    const at = (...parts) => path.join(folder, ...parts);
    if (process.platform !== 'win32') {
      if (fs.existsSync(at('codex'))) return [at('codex')];
      continue;
    }
    if (fs.existsSync(at('codex.exe'))) return [at('codex.exe')];
    const script = at('node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (fs.existsSync(at('codex.cmd')) && fs.existsSync(script))
      return [process.execPath, script];
  }
  throw new Error(
    "Codex isn't installed here. To get it: npm install -g @openai/codex",
  );
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      stdio: 'inherit',
    });
    // Codex handles these itself. Without this, the copy would stay behind.
    const ignore = () => {};
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, ignore);
    child.on('error', reject);
    child.on('close', (code, signal) => resolve(signal ? 1 : code));
  });
}

module.exports = {
  findCodex,
  newId: () => crypto.randomUUID(),
  putCopy,
  run,
  settings,
  windowOf,
};
