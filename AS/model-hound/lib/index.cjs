// Finds the model servers running on this machine, and trusted ones on the local
// network, and picks a model for a job.
const { createChat } = require('./chat.cjs');
const { identify, unlisted } = require('./identify.cjs');
const { look, neighbours, networks } = require('./network.cjs');
const { canResize, contextOf, pick } = require('./pick.cjs');
const { KNOWN, localPorts } = require('./ports.cjs');
const { historyOf, speedOf } = require('./speed.cjs');
const { isTrusted, mayLook, trusted } = require('./trust.cjs');

// An instance in LM Studio has an id of its own, so its model's key is what's
// remembered.
const withHistory = (server) => ({
  ...server,
  models: server.models.map((model) => ({
    ...model,
    speed: speedOf(server.url, model.key || model.id),
    history: historyOf(server.url, model.key || model.id),
  })),
});

async function findLocal({ ports, timeout = 1500 } = {}) {
  const asked = ports || (await localPorts());
  const found = await Promise.all(
    asked.map(async (port) => {
      // Some servers listen on only one of the two.
      const both = await Promise.all(
        ['127.0.0.1', '[::1]'].map((host) =>
          identify(`http://${host}:${port}`, { timeout }),
        ),
      );
      for (const server of both) {
        // Plenty of programs ask for a key. Without one there's no telling
        // what they are, so only the usual ports count.
        if (server && !(server.locked && !KNOWN[port]))
          return withHistory({ ...server, local: true });
      }
      return null;
    }),
  );
  return { servers: found.filter(Boolean), asked };
}

// The trusted servers that can be reached now. Each is asked for its models
// again, and its hardware address is checked again.
async function findTrusted({ timeout = 1500 } = {}) {
  const entries = trusted();
  if (!entries.length) return [];
  const here = await networks();
  const found = [];
  for (const network of here) {
    const missing = [];
    const at = async (entry, host) => {
      const server = await identify(`http://${host}:${entry.port}`, {
        timeout,
      });
      const mac = (await neighbours(host)).get(host) || null;
      const known = { ...server, local: false, host, port: entry.port, mac };
      return server && isTrusted(known, network) ? { ...known, network } : null;
    };
    for (const entry of entries.filter((one) => one.network === network.id)) {
      let server = await at(entry, entry.host);
      // The router may have given the machine another address since.
      for (const [host, mac] of server ? [] : await neighbours())
        if (mac === entry.mac && host !== entry.host)
          server ||= await at(entry, host);
      if (server) found.push(server);
      else missing.push(entry);
    }
    if (missing.length && mayLook(network))
      for (const server of await look(network))
        if (
          isTrusted(server, network) &&
          !found.some((one) => one.url === server.url)
        )
          found.push({ ...server, network });
  }
  return found.map(withHistory);
}

// Every server on the networks that the user allowed it to search, trusted or
// not. The networks come back too, so a caller can ask about new ones.
async function findNearby() {
  const here = await networks();
  const servers = [];
  for (const network of here) {
    network.look = mayLook(network);
    if (!network.look) continue;
    for (const server of await look(network))
      servers.push(
        withHistory({
          ...server,
          network,
          trusted: isTrusted(server, network),
        }),
      );
  }
  return { networks: here, servers };
}

// One server that the user named, wherever it is.
async function findNamed(address, { model, timeout = 5000 } = {}) {
  const url = new URL(
    /^https?:\/\//.test(address) ? address : `http://${address}`,
  );
  const base = `${url.origin}${url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
  const found = await identify(base, { timeout });
  // Some servers don't list their models, or not all of them. Whoever names
  // both the server and the model is taken at their word.
  const listed = found?.models.some((one) =>
    [one.id, one.key, one.name].includes(model),
  );
  const server =
    model && !listed
      ? { url: base, kind: 'unknown', locked: false, models: [unlisted(model)] }
      : found;
  if (!server) throw new Error(`No model server answered at ${base}`);
  const local = /^(127\.|localhost$|\[::1\]$)/.test(url.hostname);
  return withHistory({ ...server, local });
}

// Everything a caller needs to send the job: where, to which model, and how
// many tokens it takes in.
function targetOf(best, need) {
  const { server, id, key, loaded, context } = best;
  const target = {
    url: server.url,
    kind: server.kind,
    model: id,
    key,
    loaded,
    ...(server.network && {
      nearby: {
        network: server.network.id,
        host: server.host,
        port: server.port,
        mac: server.mac,
      },
    }),
  };
  // Asking Ollama for another size than it has loaded makes it load again.
  if (!canResize(best) || (loaded && !need.load)) return { ...target, context };
  const longest = contextOf(best);
  const wanted = longest ? Math.min(need.context, longest) : need.context;
  return { ...target, context: Math.max(wanted, (loaded && context) || 0) };
}

// Finds, picks and gets ready to talk. An address or a model that the caller
// names wins over the choice made here.
async function choose({ endpoint, model, ...need } = {}) {
  const { servers, asked } = endpoint
    ? { servers: [await findNamed(endpoint, { model })], asked: [] }
    : await findLocal();
  if (!endpoint) servers.push(...(await findTrusted()));
  const wanted = model
    ? servers.map((server) => ({
        ...server,
        models: server.models.filter((one) =>
          [one.id, one.key, one.name].includes(model),
        ),
      }))
    : servers;
  const choice = pick(wanted, { ...need, named: Boolean(model) });
  return {
    ...choice,
    servers,
    asked,
    target: choice.best && targetOf(choice.best, choice.need),
  };
}

module.exports = {
  KNOWN,
  choose,
  createChat,
  findLocal,
  findNamed,
  findNearby,
  findTrusted,
  pick,
};
