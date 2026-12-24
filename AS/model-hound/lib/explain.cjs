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
  return `  ${model.id}  (${facts.join(', ')})`;
}

const describeServer = (server) =>
  [
    `${server.kind || 'A server'} at ${server.url}`,
    ...(server.locked ? ['  It wants a key before it says anything.'] : []),
    ...(!server.locked && !server.models.length ? ['  It has no models.'] : []),
    ...server.models.map((model) => describeModel({ ...model, server })),
  ].join('\n');

const describePick = ({ best, why }) =>
  `Picked ${best.id} on ${best.server.kind === 'unknown' ? 'the server' : best.server.kind} at ${best.server.url}: ${why}.`;

function describeNothing({ servers, asked, refused, need }) {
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

module.exports = { describeNothing, describePick, describeServer };
