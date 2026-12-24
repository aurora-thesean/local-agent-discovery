const { execFile } = require('node:child_process');
const { localPorts } = require('./AS/model-hound/lib/ports.cjs');
const { neighbours, networks, look } = require('./AS/model-hound/lib/network.cjs');
const { findLocal, findTrusted, findNearby } = require('./AS/model-hound/lib/index.cjs');
const run = (program, args) => new Promise((resolve) => execFile(program, args, { timeout: 20000 }, (error, out, err) => resolve({ error: error && (error.code || error.signal || error.message), out, err })));
const mask = (text) => text.replace(/([0-9a-f]{2}-){5}[0-9a-f]{2}/gi, 'MM-MM-MM-MM-MM-MM');
async function time(name, work) {
  const started = performance.now();
  const result = await work();
  console.log(`\n== ${name}: ${Math.round(performance.now() - started)} ms`);
  return result;
}
(async () => {
  const arp = await time('arp -a', () => run('arp', ['-a']));
  console.log(arp.error, JSON.stringify(mask(arp.out).slice(0, 700)));
  const route = await time('route', () => run('route', ['print', '-4', '0.0.0.0']));
  console.log(route.error, JSON.stringify(route.out.slice(0, 700)));
  await time('netstat', () => run('netstat', ['-ano', '-p', 'TCP']));
  console.log((await time('ports', localPorts)).length, 'ports');
  console.log([...(await time('neighbours', neighbours)).keys()].length, 'neighbours');
  const here = await time('networks', networks);
  console.log(here.map(({ name, range, routerMac }) => ({ name, range, mac: Boolean(routerMac) })));
  await time('findLocal', findLocal);
  await time('findTrusted', findTrusted);
  for (const network of here) await time(`look ${network.range}`, () => look(network));
  const s = performance.now();
  const net = require('node:net');
  await new Promise((r) => { const c = net.connect({ host: '127.0.0.1', port: 9 }); c.on('error', r); c.on('connect', r); });
  console.log('refused on 127.0.0.1 after', Math.round(performance.now() - s), 'ms');
})();
