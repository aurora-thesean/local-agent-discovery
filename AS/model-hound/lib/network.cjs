// Looks for model servers on the local network, and tells networks and
// machines apart.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const { identify } = require('./identify.cjs');
const { KNOWN } = require('./ports.cjs');
const { run } = require('./run.cjs');

// Networks that only exist inside this machine, made by containers and
// virtual machines.
const INSIDE =
  /^(docker|br-|veth|virbr|vmnet|vboxnet|podman|cni|lxc)|WSL|Hyper-V|VirtualBox|VMware/i;

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const toNumber = (address) =>
  address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
const toAddress = (number) =>
  [24, 16, 8, 0]
    .map((shift) => Math.floor(number / 2 ** shift) % 256)
    .join('.');

const isPrivate = (address) =>
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);

// "AA-B-cc..." in any system's spelling, as aa:0b:cc. null for no address.
function tidyMac(text) {
  const parts = (text || '').toLowerCase().split(/[:-]/);
  if (parts.length !== 6) return null;
  const mac = parts.map((part) => part.padStart(2, '0')).join(':');
  return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) &&
    !/^(00:){5}00$|^(ff:){5}ff$/.test(mac)
    ? mac
    : null;
}

// What this machine has noted of its neighbours: address to hardware address.
// Asking can take seconds on Windows, so it's asked once, and again only when
// an address that must be there by now is missing.
let noted;
async function neighbours(...expected) {
  const known = await (noted ??= readNeighbours());
  if (expected.every((one) => known.has(one))) return known;
  return (noted = readNeighbours({ fresh: true }));
}

async function readNeighbours(options) {
  const text =
    process.platform === 'linux'
      ? read('/proc/net/arp')
      : await run(
          'arp',
          process.platform === 'win32' ? ['-a'] : ['-an'],
          options,
        );
  const found = new Map();
  for (const line of text.split('\n')) {
    const address = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(line)?.[1];
    const mac = tidyMac(
      /\b[0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5}\b/i.exec(line)?.[0],
    );
    if (address && mac) found.set(address, mac);
  }
  return found;
}

async function gateways() {
  if (process.platform === 'linux')
    return [
      ...read('/proc/net/route').matchAll(/^\S+\t0{8}\t([0-9A-F]{8})\t/gm),
    ].map(([, hex]) =>
      hex
        .match(/../g)
        .reverse()
        .map((part) => parseInt(part, 16))
        .join('.'),
    );
  if (process.platform === 'win32')
    return [
      ...(await run('route', ['print', '-4', '0.0.0.0'])).matchAll(
        /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\S+)/gm,
      ),
    ].map(([, address]) => address);
  return [
    ...(await run('route', ['-n', 'get', 'default'])).matchAll(
      /gateway: (\S+)/g,
    ),
  ].map(([, address]) => address);
}

// The networks this machine is on now. A network is known again by its
// router's hardware address, because most homes use the same few ranges.
async function networks() {
  const routers = (await gateways()).filter(isPrivate);
  let known = await neighbours();
  // A machine that has just joined hasn't noted its router yet. Any attempt
  // to reach it makes that happen, also when nothing answers.
  const strangers = routers.filter((one) => !known.has(one));
  if (strangers.length) {
    await Promise.all(strangers.map((one) => answers(one, 80, 1000)));
    known = await neighbours(...strangers);
  }
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !INSIDE.test(name))
    .flatMap(([name, addresses]) => addresses.map((one) => ({ name, ...one })))
    .filter(
      (one) => one.family === 'IPv4' && !one.internal && isPrivate(one.address),
    )
    .map(({ name, address, cidr }) => {
      const bits = Number(cidr.split('/')[1]);
      const size = 2 ** (32 - bits);
      const start = Math.floor(toNumber(address) / size) * size;
      const router = routers.find(
        (one) => Math.floor(toNumber(one) / size) * size === start,
      );
      const mac = known.get(router) || null;
      const range = `${toAddress(start)}/${bits}`;
      return {
        id: crypto
          .createHash('sha256')
          .update(`${range} ${mac}`)
          .digest('hex')
          .slice(0, 16),
        name,
        address,
        range,
        router: router || null,
        routerMac: mac,
      };
    });
}

// Every other address nearby. In a network larger than 256 addresses, only
// the 256 around this machine's own.
function addressesOn({ address, range }) {
  const bits = Math.max(24, Number(range.split('/')[1]));
  const size = 2 ** (32 - bits);
  const start = Math.floor(toNumber(address) / size) * size;
  const all = [];
  for (let one = start + 1; one < start + size - 1; one++)
    if (toAddress(one) !== address) all.push(toAddress(one));
  return all;
}

const answers = (host, port, timeout) =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const end = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeout, () => end(false));
    socket.on('connect', () => end(true));
    socket.on('error', () => end(false));
  });

async function inTurns(items, atOnce, work) {
  const queue = [...items];
  const results = [];
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      while (queue.length) results.push(await work(queue.shift()));
    }),
  );
  return results;
}

// Asks the usual ports of every address nearby for a list of models.
async function look(network, { ports, timeout = 1500, atOnce = 256 } = {}) {
  const doors = addressesOn(network).flatMap((host) =>
    (ports || Object.keys(KNOWN).map(Number)).map((port) => ({ host, port })),
  );
  const open = (
    await inTurns(doors, atOnce, async (door) =>
      (await answers(door.host, door.port, timeout)) ? door : null,
    )
  ).filter(Boolean);
  const servers = await Promise.all(
    open.map(async ({ host, port }) => {
      const server = await identify(`http://${host}:${port}`, {
        timeout: 10000,
      });
      return server && { ...server, local: false, host, port };
    }),
  );
  const macs = await neighbours(
    ...servers.filter(Boolean).map((server) => server.host),
  );
  return servers
    .filter(Boolean)
    .map((server) => ({ ...server, mac: macs.get(server.host) || null }))
    .sort((a, b) => toNumber(a.host) - toNumber(b.host) || a.port - b.port);
}

module.exports = {
  addressesOn,
  answers,
  isPrivate,
  look,
  neighbours,
  networks,
  tidyMac,
};
