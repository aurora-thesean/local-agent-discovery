#!/usr/bin/env node
// model-hound: finds the model servers that are running and picks a model.
const { parseArgs } = require('node:util');
const { choose, createChat } = require('../lib/index.cjs');
const {
  describeNearby,
  describeNothing,
  describePick,
  describeServer,
  trustCommand,
} = require('../lib/explain.cjs');

const {
  forgetOne,
  listTrusted,
  lookAround,
  trustOne,
  untrustedNearby,
} = require('../lib/nearby.cjs');

const HELP = `model-hound: find the model servers that are running, and pick a model

Usage:
  model-hound          Lists every server and model found, and the one it picks
  model-hound pick     Prints only the pick
  model-hound network  Looks for servers on the network this machine is on, and
                       offers to trust them
  model-hound trust <host:port> --once | --for 8h | --always
  model-hound trusted  Lists the servers that are trusted
  model-hound forget <host:port> | all
  model-hound time     Times the pick on a short made-up text, and remembers it

What the job needs:
  --context <tokens>   How much it would like to read (default 8192)
  --tools              It has to call tools

Your own choice wins:
  --endpoint <url>     Use this server
  --model <name>       Use this model

  --json               Machine-readable output

On this machine it asks the usual ports of LM Studio, Ollama, vLLM and llama.cpp,
and every other port something here is listening on, for a list of models.

On a network it asks only the usual ports, and only after somebody has allowed
it once for that network. --look allows it without a question, --no-look turns
it down. A server found there is picked only once it's trusted.

Exit code 1 means that nothing fits.`;

const FILLER = Array.from(
  { length: 40 },
  (_, line) => `Shelf ${line + 1} holds ${(line * 37) % 91} jars of plum jam.`,
).join('\n');

const publicModel = ({ server, ...model }) => ({
  ...model,
  ...(server && { server: { url: server.url, kind: server.kind } }),
});

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      context: { type: 'string', default: '8192' },
      tools: { type: 'boolean', default: false },
      endpoint: { type: 'string' },
      model: { type: 'string' },
      look: { type: 'boolean' },
      'no-look': { type: 'boolean', default: false },
      once: { type: 'boolean', default: false },
      always: { type: 'boolean', default: false },
      for: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command = 'list'] = positionals;
  if (values.help) return console.log(HELP);
  const [, address] = positionals;
  const person = Boolean(process.stdin.isTTY && process.stderr.isTTY);
  if (command === 'trust')
    return trustOne(address, { ...values, time: values.for });
  if (command === 'trusted') return listTrusted(values);
  if (command === 'forget') return forgetOne(address);
  if (command === 'network') {
    const look = values['no-look'] ? false : values.look;
    if (!(await lookAround({ ...values, look, person }))) process.exitCode = 1;
    return undefined;
  }
  if (!['list', 'pick', 'time'].includes(command))
    throw new Error(`Unknown command: ${command}. Try --help`);
  const context = Number(values.context);
  if (!(context > 0)) throw new Error('--context takes a number above 0');

  const { endpoint, model, tools } = values;
  const choice = await choose({ endpoint, model, context, tools });
  const { best, why, target, servers, asked, refused } = choice;
  // Whoever wants the whole picture, or got nothing, hears about servers
  // nearby as well.
  const nearby =
    !endpoint && (command === 'list' || !best)
      ? await untrustedNearby({ person: person && !values.json })
      : { servers: [], unasked: [] };
  let speed;
  if (command === 'time' && best) {
    const ask = createChat(target, { maxTokens: 100 });
    // Once to load it, once to time it. The text differs from the last time,
    // so nothing is left over in the server's memory.
    await ask([{ role: 'user', content: 'Say ok.' }], { maxTokens: 1 });
    ({ speed } = await ask([
      {
        role: 'user',
        content: `Stock list ${Date.now()}\n${FILLER}\n\nDescribe the shelves in a few sentences.`,
      },
    ]));
  }
  if (!best) process.exitCode = 1;
  if (values.json)
    return console.log(
      JSON.stringify(
        {
          picked: best && { ...publicModel(best), why, target },
          ...(speed && { speed }),
          ...(command === 'list' && {
            servers: servers.map((server) => ({
              ...server,
              models: server.models.map(publicModel),
            })),
          }),
          refused: refused.map(({ model: one, why: reason }) => ({
            id: one.id,
            url: one.server.url,
            why: reason,
          })),
          ports_asked: asked.length,
          not_trusted_yet: nearby.servers.map(({ network, ...server }) => ({
            ...server,
            to_trust: trustCommand(server),
          })),
          networks_not_looked_on: nearby.unasked.map(({ range }) => range),
        },
        null,
        2,
      ),
    );
  if (command === 'list' && servers.length)
    console.log(`${servers.map(describeServer).join('\n\n')}\n`);
  if (best) console.log(describePick(choice));
  else console.error(describeNothing(choice));
  const notes = describeNearby(nearby);
  if (notes) console.error(`\n${notes}`);
  if (!best) return;
  if (speed)
    console.log(
      `Timed now: reads ${Math.round(speed.read)} and writes ${speed.written.toFixed(1)} tokens a second.`,
    );
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`model-hound: ${error.message}`);
  process.exitCode = 1;
});
