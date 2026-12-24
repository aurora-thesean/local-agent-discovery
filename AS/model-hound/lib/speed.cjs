// Remembers how fast each model was when it last did something here. The file
// holds addresses, model names and numbers, never any text.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function folder(env = process.env) {
  if (env.MODEL_HOUND_HOME) return env.MODEL_HOUND_HOME;
  const home = os.homedir();
  const base =
    process.platform === 'win32'
      ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
      : env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  return path.join(base, 'model-hound');
}

function readFile(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder(), name), 'utf8'));
  } catch {
    return {};
  }
}

// Through a second file, so a reader never sees half of it.
function writeFile(name, value) {
  fs.mkdirSync(folder(), { recursive: true, mode: 0o700 });
  const file = path.join(folder(), name);
  const next = `${file}.${process.pid}`;
  fs.writeFileSync(next, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(next, file);
}

const keyOf = (url, id) => `${url} ${id}`;

const speedOf = (url, id) => readFile('speed.json')[keyOf(url, id)] || null;

function rememberSpeed(url, id, { read, written }) {
  if (!(written > 0)) return;
  const round = (value) => (value ? Math.round(value * 10) / 10 : null);
  writeFile('speed.json', {
    ...readFile('speed.json'),
    [keyOf(url, id)]: {
      read: round(read),
      written: round(written),
      at: new Date().toISOString(),
    },
  });
}

module.exports = { folder, readFile, rememberSpeed, speedOf, writeFile };
