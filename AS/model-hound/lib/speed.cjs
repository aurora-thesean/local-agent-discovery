// Remembers how fast each model was when it last did something here, and which
// ones loaded or failed to. The files hold addresses, model names, numbers and
// what a server gave as its reason, never any text that was sent.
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

// An earlier version took a slow load for a failed one.
function historyOf(url, id) {
  const { failed, ...rest } = readFile('loads.json')[keyOf(url, id)] || {};
  const known =
    failed && !/^not done after/.test(failed.why) ? { failed, ...rest } : rest;
  return Object.keys(known).length ? known : null;
}

// Noted before a load, so that a run that was cut off isn't followed by a
// second load of the same model.
function rememberStart(url, id, started = new Date().toISOString()) {
  const all = readFile('loads.json');
  all[keyOf(url, id)] = { ...all[keyOf(url, id)], started };
  writeFile('loads.json', all);
}

// A model that works again after it failed is no longer held back.
function rememberLoad(url, id, failure) {
  const all = readFile('loads.json');
  const at = new Date().toISOString();
  const { worked } = all[keyOf(url, id)] || {};
  all[keyOf(url, id)] = failure
    ? {
        ...(worked && { worked }),
        failed: { at, why: String(failure).replace(/\s+/g, ' ').slice(0, 200) },
      }
    : { worked: at };
  writeFile('loads.json', all);
}

module.exports = {
  folder,
  historyOf,
  readFile,
  rememberLoad,
  rememberSpeed,
  rememberStart,
  speedOf,
  writeFile,
};
