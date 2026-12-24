// Chooses a model for a job, and says why.
const os = require('node:os');

// Below this, a model lost what it had just read in this repository's own
// tests (AS/sesh-tern/benchmark).
const SMALL = 3;
// Tokens written per second. Slower than this, a job takes most of an hour.
const SLOW = 3;

// Models within a doubling of each other count as the same size.
const tier = (billions) =>
  billions ? Math.max(0, Math.floor(Math.log2(billions / SMALL))) : 0;

// Ollama loads a model again when it's asked for another size, and LM Studio
// takes one while loading. The others keep the size they were started with.
const canResize = ({ server, loaded }) =>
  server?.kind === 'Ollama' || (server?.kind === 'LM Studio' && !loaded);

const contextOf = (model) =>
  canResize(model)
    ? (model.contextMax ?? model.context)
    : (model.context ?? (model.loaded ? null : model.contextMax));

// Why a model can't be used at all, or null.
function unfit(model, need) {
  if (model.type === 'embedding') return 'it only makes embeddings';
  if (model.type === 'other') return "it isn't a chat model";
  // Whoever names a model has decided the rest.
  if (need.named) return null;
  if (model.cloud)
    return 'its server would send the text on to another company or machine';
  if (need.tools && model.tools === false) return "it can't call tools";
  const context = contextOf(model);
  if (context && context < need.least)
    return `it takes in ${context} tokens and the job needs ${need.least}`;
  if (model.server.local && !model.loaded && model.bytes > need.memory * 0.75)
    return "it's too big for this machine's memory";
  return null;
}

// Earlier entries matter more. Higher is better.
const rank = (model, need) => [
  need.tools ? Number(model.tools === true) : 0,
  Number(!(model.billions < SMALL)),
  Number(!(contextOf(model) < need.context)),
  Number(!(model.speed?.written < SLOW)),
  tier(model.billions),
  Number(model.loaded === true),
  model.speed?.written || 0,
  model.billions || 0,
];

function reasons(model, need) {
  const parts = [];
  if (model.billions) parts.push(`${Number(model.billions.toFixed(1))}B`);
  if (need.tools)
    parts.push(
      model.tools ? 'calls tools' : "its server doesn't say if it calls tools",
    );
  const context = contextOf(model);
  if (!context) parts.push("its server doesn't say how much it takes in");
  else
    parts.push(
      context < need.context
        ? `takes in ${context} tokens, less than the ${need.context} asked for`
        : `takes in ${context} tokens`,
    );
  if (model.cloud)
    parts.push('its server sends the text on to another company or machine');
  if (model.loaded) parts.push('already loaded');
  if (model.loaded === false) parts.push('has to load first');
  parts.push(
    model.speed
      ? `wrote ${model.speed.written} tokens a second when last timed`
      : 'never timed here',
  );
  return parts.join(', ');
}

// need: { context, least, tools }. context is what the job would like,
// least is what it can't do without.
function pick(servers, wanted = {}) {
  const need = {
    context: 8192,
    tools: false,
    memory: os.totalmem(),
    ...wanted,
  };
  need.least ??= Math.min(need.context, 2048);
  const models = servers.flatMap((server) =>
    server.models.map((model) => ({ ...model, server })),
  );
  const refused = [];
  const fit = models.filter((model) => {
    const why = unfit(model, need);
    if (why) refused.push({ model, why });
    return !why;
  });
  const ranked = fit
    .map((model) => ({ model, order: rank(model, need) }))
    .sort((a, b) => {
      const at = a.order.findIndex((value, index) => value !== b.order[index]);
      return at < 0 ? 0 : b.order[at] - a.order[at];
    })
    .map(({ model }) => model);
  const [best] = ranked;
  return {
    best: best || null,
    why: best ? reasons(best, need) : null,
    others: ranked.slice(1),
    refused,
    need,
  };
}

module.exports = { canResize, contextOf, pick };
