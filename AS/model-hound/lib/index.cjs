// Finds the model servers running on this machine and picks a model for a job.
const { createChat } = require('./chat.cjs');
const { identify, unlisted } = require('./identify.cjs');
const { canResize, contextOf, pick } = require('./pick.cjs');
const { KNOWN, localPorts } = require('./ports.cjs');
const { speedOf } = require('./speed.cjs');

const withSpeeds = (server) => ({
  ...server,
  models: server.models.map((model) => ({
    ...model,
    speed: speedOf(server.url, model.id),
  })),
});

async function findLocal({ ports, timeout = 1500 } = {}) {
  const asked = ports || (await localPorts());
  const found = await Promise.all(
    asked.map(async (port) => {
      // Some servers listen on only one of the two.
      for (const host of ['127.0.0.1', '[::1]']) {
        const server = await identify(`http://${host}:${port}`, { timeout });
        // Plenty of programs ask for a key. Without one there's no telling
        // what they are, so only the usual ports count.
        if (server && !(server.locked && !KNOWN[port]))
          return withSpeeds({ ...server, local: true });
      }
      return null;
    }),
  );
  return { servers: found.filter(Boolean), asked };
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
  return withSpeeds({ ...server, local });
}

// Everything a caller needs to send the job: where, to which model, and how
// many tokens it takes in.
function targetOf(best, need) {
  const { server, id, key, loaded, context } = best;
  const target = { url: server.url, kind: server.kind, model: id, key, loaded };
  if (!canResize(best)) return { ...target, context };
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

module.exports = { KNOWN, choose, createChat, findLocal, findNamed, pick };
