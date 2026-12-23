// Separate machines on a made-up network, built from Linux network
// namespaces. It needs root, so it's skipped everywhere else:
//   sudo node --test test/lan.test.cjs
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const skip =
  process.platform !== 'linux' ||
  process.getuid() !== 0 ||
  spawnSync('ip', ['-V']).status !== 0
    ? 'needs Linux, root and iproute2'
    : false;

const HOUND = path.join(__dirname, '../bin/model-hound.cjs');
const LIB = path.join(__dirname, '../lib/index.cjs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'model-hound-lan-'));
const env = { ...process.env, MODEL_HOUND_HOME: home };
const ip = (text) => execFileSync('ip', text.split(' '), { stdio: 'pipe' });
const started = [];

const on = (machine, args) => {
  const { status, stdout, stderr } = spawnSync(
    'ip',
    ['netns', 'exec', `mh-${machine}`, process.execPath, ...args],
    { env, encoding: 'utf8' },
  );
  return { status, stdout, stderr };
};
const hound = (...args) => on('laptop', [HOUND, ...args]);
const pick = () => JSON.parse(hound('pick', '--json').stdout).picked;

// Prints one line for each text that reaches it.
const SERVER = `
const fake = require(${JSON.stringify(path.join(__dirname, 'fakes.cjs'))});
const [, host, id] = process.argv;
fake.serve({
  ...fake.vllm([{ id, max_model_len: 8192 }]),
  '/v1/chat/completions': (body, response) => {
    console.log('TEXT');
    response.end('data: {"choices":[{"delta":{"content":"hi"}}]}\\n\\n');
  },
}, host, 8000).then(() => console.log('UP'));`;

async function start(machine, id) {
  const child = spawn(
    'ip',
    [
      'netns',
      'exec',
      `mh-${machine}`,
      process.execPath,
      '-e',
      SERVER,
      '0.0.0.0',
      id,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  started.push(child);
  child.heard = '';
  await new Promise((resolve) =>
    child.stdout.on('data', (part) => {
      child.heard += part;
      resolve();
    }),
  );
  return child;
}

function plug(machine, number) {
  ip(`netns add mh-${machine}`);
  ip(`link add mh${number} type veth peer name eth0 netns mh-${machine}`);
  ip(`link set mh${number} master mhlan up`);
  ip(`-n mh-${machine} link set lo up`);
  ip(`-n mh-${machine} link set eth0 address 02:00:00:00:00:0${number}`);
  ip(`-n mh-${machine} addr add 192.168.77.1${number}/24 dev eth0`);
  ip(`-n mh-${machine} link set eth0 up`);
  ip(`-n mh-${machine} route add default via 192.168.77.1`);
}

const clean = () => {
  for (const child of started) child.kill();
  for (const machine of ['laptop', 'desktop', 'other'])
    spawnSync('ip', ['netns', 'del', `mh-${machine}`]);
  spawnSync('ip', ['link', 'del', 'mhlan']);
};

before(() => {
  if (skip) return;
  clean();
  ip('link add mhlan address 02:00:00:00:00:aa type bridge');
  ip('addr add 192.168.77.1/24 dev mhlan');
  ip('link set mhlan up');
  plug('laptop', 1);
  plug('desktop', 2);
  plug('other', 3);
});
after(() => {
  if (!skip) clean();
  fs.rmSync(home, { recursive: true, force: true });
});

test(
  'a server on another machine: found, trusted, moved, copied',
  { skip },
  async () => {
    const desktop = await start('desktop', 'desk-8b');
    await start('other', 'other-8b');

    // Nobody has allowed a search, so nothing is searched.
    let seen = JSON.parse(hound('network', '--json').stdout);
    assert.deepEqual(seen.networks, [
      { range: '192.168.77.0/24', name: 'eth0', look: null },
    ]);
    assert.deepEqual(seen.servers, []);

    seen = JSON.parse(hound('network', '--look', '--json').stdout);
    assert.deepEqual(
      seen.servers.map(({ host, trusted }) => [host, trusted]),
      [
        ['192.168.77.12', false],
        ['192.168.77.13', false],
      ],
    );
    assert.equal(pick(), null, 'found is not trusted');
    assert.match(
      hound('pick').stderr,
      /model-hound trust 192\.168\.77\.12:8000/,
    );

    // For one job: gone once text has been sent, not before.
    assert.equal(hound('trust', '192.168.77.12:8000', '--once').status, 0);
    assert.equal(pick().id, 'desk-8b');
    assert.equal(pick().id, 'desk-8b');
    const talk = `const { choose, createChat } = require(${JSON.stringify(LIB)});
    choose().then(({ target }) => createChat(target)([{ role: 'user', content: 'x' }]))
      .then(({ text }) => console.log(text));`;
    assert.equal(on('laptop', ['-e', talk]).stdout, 'hi\n');
    assert.equal(pick(), null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(desktop.heard.match(/TEXT/g).length, 1);

    // For good: the router gives the desktop another address.
    hound('trust', '192.168.77.12:8000', '--always');
    ip('-n mh-desktop addr del 192.168.77.12/24 dev eth0');
    ip('-n mh-desktop addr add 192.168.77.40/24 dev eth0');
    ip('-n mh-desktop route add default via 192.168.77.1');
    assert.equal(pick().server.url, 'http://192.168.77.40:8000');

    // Another machine takes the desktop's old address.
    ip('-n mh-desktop link set eth0 down');
    ip('-n mh-other addr add 192.168.77.12/24 dev eth0');
    ip('-n mh-laptop neigh flush all');
    assert.equal(pick(), null, 'the address alone is not enough');

    // The same address range behind another router is another network.
    ip('-n mh-desktop link set eth0 up');
    ip('-n mh-desktop route add default via 192.168.77.1');
    assert.equal(pick().id, 'desk-8b');
    ip('link set mhlan address 02:00:00:00:00:bb');
    ip('-n mh-laptop neigh flush all');
    assert.equal(pick(), null);

    ip('link set mhlan address 02:00:00:00:00:aa');
    ip('-n mh-laptop neigh flush all');
    assert.equal(pick().id, 'desk-8b');
    hound('forget', 'all');
    assert.equal(pick(), null);
  },
);
