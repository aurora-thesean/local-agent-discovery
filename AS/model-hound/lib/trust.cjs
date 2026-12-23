// Remembers which networks may be searched and which servers on them may be
// sent text.
//
// Trust is tied to the network, the server machine's hardware address and the
// port. It survives a new address from the router. It ends when any of the
// three changes, and that can't be more certain than a hardware address is:
// someone already on the network can copy one.
const { readFile, writeFile } = require('./speed.cjs');

const FILE = 'trust.json';
const load = () => ({ networks: {}, servers: [], ...readFile(FILE) });

const mayLook = (network) => load().networks[network.id]?.look ?? null;

function setLook(network, allowed) {
  const all = load();
  all.networks[network.id] = {
    look: allowed,
    range: network.range,
    at: new Date().toISOString(),
  };
  writeFile(FILE, all);
}

const same = (entry, server, network) =>
  entry.network === network.id &&
  entry.port === server.port &&
  (entry.mac ? entry.mac === server.mac : entry.host === server.host);

const alive = (entry, now = Date.now()) =>
  !entry.until || Date.parse(entry.until) > now;

// Everything that's trusted now, on this network or another.
const trusted = () => load().servers.filter((entry) => alive(entry));

const isTrusted = (server, network) =>
  trusted().some((entry) => same(entry, server, network));

// how: { once: true }, { until: Date } or {} for good
function trust(server, network, { once = false, until } = {}) {
  const all = load();
  const entry = {
    network: network.id,
    range: network.range,
    host: server.host,
    port: server.port,
    mac: server.mac,
    kind: server.kind,
    ...(once && { once: true }),
    ...(until && { until: until.toISOString() }),
  };
  all.servers = [
    ...all.servers.filter((one) => alive(one) && !same(one, server, network)),
    entry,
  ];
  writeFile(FILE, all);
  return entry;
}

function forget(test) {
  const all = load();
  const gone = all.servers.filter(test);
  all.servers = all.servers.filter((entry) => !test(entry));
  if (gone.length) writeFile(FILE, all);
  return gone;
}

// Called when text is about to go to a server.
const useUp = (server, network) =>
  forget((entry) => entry.once && same(entry, server, network));

module.exports = {
  alive,
  forget,
  isTrusted,
  mayLook,
  setLook,
  trust,
  trusted,
  useUp,
};
