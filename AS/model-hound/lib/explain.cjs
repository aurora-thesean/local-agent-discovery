// The words for what was found, what was picked, and what to do when nothing
// was.
const { KNOWN } = require('./ports.cjs');
const { contextOf } = require('./pick.cjs');

const size = (model) =>
  model.billions ? `${Number(model.billions.toFixed(1))}B` : 'size unknown';
const yes = (value, words) =>
  value === null ? `${words}: unknown` : value ? words : `no ${words}`;

function describeModel(model) {
  const facts = [size(model)];
  if (model.type !== 'chat') facts.push(model.type || 'type unknown');
  if (model.type !== 'embedding') facts.push(yes(model.tools, 'tools'));
  const context = contextOf(model);
  facts.push(context ? `${context} tokens` : 'tokens: unknown');
  if (model.loaded !== null) facts.push(model.loaded ? 'loaded' : 'not loaded');
  if (model.cloud) facts.push('runs elsewhere');
  if (model.speed) facts.push(`${model.speed.written} tokens/s`);
  if (model.history?.failed && !model.loaded) facts.push('failed to load');
  return `  ${model.id}  (${facts.join(', ')})`;
}

const describeServer = (server) =>
  [
    `${server.kind || 'A server'} at ${server.url}${server.trusted === false ? '  NOT TRUSTED YET' : ''}${server.trusted ? '  trusted' : ''}`,
    ...(server.locked ? ['  It wants a key before it says anything.'] : []),
    ...(!server.locked && !server.models.length ? ['  It has no models.'] : []),
    ...server.models.map((model) => describeModel({ ...model, server })),
  ].join('\n');

const describePick = ({ best, why }) =>
  `Picked ${best.id} on ${best.server.kind === 'unknown' ? 'the server' : best.server.kind} at ${best.server.url}: ${why}.`;

// A model would do, but nobody has allowed it to load. command: what to type
// in front of --model.
function describeCold({ cold, servers }, command = 'model-hound pick') {
  const [{ model, why }, ...rest] = cold;
  const kinds = new Set(servers.map((server) => server.kind));
  return [
    'No model that fits is loaded, and nothing is loaded without your say.',
    `This one would do: ${model.id} on ${model.server.kind || 'the server'} at ${model.server.url}: ${why}.`,
    'To load it and go on:',
    `  ${command} --model ${JSON.stringify(model.key || model.id)}`,
    ...(rest.length
      ? [
          `Others that fit: ${rest
            .slice(0, 4)
            .map((one) => one.model.key || one.model.id)
            .join(
              ', ',
            )}${rest.length > 4 ? `, and ${rest.length - 4} more` : ''}. --load takes the first by itself.`,
        ]
      : []),
    ...(kinds.has('LM Studio')
      ? [
          'A model that you load in LM Studio yourself is picked without asking.',
        ]
      : []),
  ].join('\n');
}

function describeNothing(choice, command) {
  const { servers, asked, refused, need, late = [] } = choice;
  if (late.length && !servers.length)
    return `${late.join(', ')} gave no answer in time. Something is there, but it's busy or stuck. Try again, or name it with --endpoint`;
  if (choice.cold?.length) return describeCold(choice, command);
  if (!servers.length)
    return [
      `No model server is running here. Asked ${asked.length} ports on this machine, among them ${Object.entries(
        KNOWN,
      )
        .map(([port, name]) => `${port} (${name})`)
        .join(', ')}.`,
      'Start one and try again:',
      '  LM Studio   lms server start',
      '  Ollama      ollama serve',
      '  llama.cpp   llama-server -m <file.gguf> --jinja',
      '  vLLM        vllm serve <model>',
      'Or name a server with --endpoint http://<host>:<port>',
    ].join('\n');
  if (!refused.length)
    return `${servers.length === 1 ? 'A server is' : 'Servers are'} running at ${servers.map((server) => server.url).join(', ')}, but none has a model that fits what was named.`;
  return [
    `No model fits. The job needs ${need.least} tokens${need.tools ? ' and tool calls' : ''}.`,
    ...refused.map(({ model, why }) => `  ${model.id}: ${why}`),
  ].join('\n');
}

function describeLoad({ model, url, minutes, others = [], underway }) {
  const start = underway
    ? `A load of ${model} at ${url} was started a short while ago and may still be running, so this waits for it.`
    : `Loading ${model} at ${url}.`;
  const beside = others.length
    ? ` Still loaded there, and sharing its memory: ${others.join(', ')}.`
    : '';
  return `${start} That can take many minutes. This waits up to ${minutes}.${beside}`;
}
const describeWait = ({ model, minutes, trouble }) =>
  trouble
    ? `The server reported: ${trouble}. This watches for up to a minute whether ${model} loads anyway.`
    : `Still loading ${model}, ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} so far.`;

// Settings from each server's documentation.
const OPENING_UP = `Most servers only answer their own machine until they're told otherwise. On the
machine that runs it:
  LM Studio   turn on "Serve on Local Network", or: lms server start --bind 0.0.0.0
  Ollama      set OLLAMA_HOST=0.0.0.0:11434 and start it again
  llama.cpp   llama-server --host 0.0.0.0 ...
  vLLM        vllm serve --host 0.0.0.0 ...
Its firewall has to let the port through as well. From then on, everybody on
that network can use it.`;

const trustCommand = (server) =>
  `model-hound trust ${server.host}:${server.port} --once | --for 8h | --always`;

function describeNearby({ servers, unasked }) {
  const parts = servers.map(describeServer);
  if (servers.length) parts.push(howToTrust(servers[0]));
  for (const { range } of unasked)
    parts.push(
      `Didn't look on the network ${range}. To allow it, now and later: model-hound network --look`,
    );
  return parts.join('\n\n');
}

const howToTrust = (server) =>
  [
    'Nothing is sent to a server until it is trusted. To trust this one:',
    `  model-hound trust ${server.host}:${server.port} --once      for one job`,
    `  model-hound trust ${server.host}:${server.port} --for 8h    for a while (m, h or d)`,
    `  model-hound trust ${server.host}:${server.port} --always    until you forget it`,
  ].join('\n');

const describeTrust = (entry) => {
  let time = 'always';
  if (entry.until) time = `until ${entry.until}`;
  if (entry.once) time = 'for one job';
  return `${entry.host}:${entry.port}  ${entry.kind || 'unknown server'}, ${time}, on ${entry.range}${entry.mac ? '' : ', known by its address only'}`;
};

module.exports = {
  describeLoad,
  describeWait,
  OPENING_UP,
  describeNearby,
  describeTrust,
  howToTrust,
  trustCommand,
  describeNothing,
  describePick,
  describeServer,
};
