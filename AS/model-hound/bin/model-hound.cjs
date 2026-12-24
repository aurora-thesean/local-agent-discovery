#!/usr/bin/env node
// model-hound: finds the model servers that are running and picks a model.
const { parseArgs } = require('node:util');
const { choose, createChat } = require('../lib/index.cjs');
const { ready } = require('../lib/chat.cjs');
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
  model-hound load     Loads a model: the one named with --model, or its own choice

What the job needs:
  --context <tokens>   How much it would like to read (default 8192)
  --tools              It has to call tools

Your own choice wins:
  --endpoint <url>     Use this server
  --model <name>       Use this model, and load it if it isn't loaded
  --load               Allow it to load a model when none that fits is loaded
  --wait <minutes>     How long loading may take (default 5)

  --json               Machine-readable output

Loaded models come first. One that isn't loaded is only named, not used, until
you allow it, because loading takes memory and can fail.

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
      load: { type: 'boolean', default: false },
      wait: { type: 'string', default: '5' },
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
  if (!['list', 'pick', 'time', 'load'].includes(command))
    throw new Error(`Unknown command: ${command}. Try --help`);
  const context = Number(values.context);
  if (!(context > 0)) throw new Error('--context takes a number above 0');

  const minutes = Number(values.wait);
  if (!(minutes > 0)) throw new Error('--wait takes a number above 0');

  const { endpoint, model, tools } = values;
  const load = values.load || command === 'load';
  const choice = await choose({ endpoint, model, context, tools, load });
  const { best, why, target, servers, asked, refused } = choice;
  // Whoever wants the whole picture, or got nothing, hears about servers
  // nearby as well.
  const nearby =
    !endpoint && (command === 'list' || !best)
      ? await untrustedNearby({ person: person && !values.json })
      : { servers: [], unasked: [] };
  let speed;
  // Looking and picking load nothing. Only these two do.
  if (['time', 'load'].includes(command) && best) {
    console.error(describePick(choice));
    target.model = await ready(target, {
      minutes,
      onLoad: ({ model: one, url }) =>
        console.error(
          `Loading ${one} at ${url}. That may take minutes, and stops after ${minutes}.`,
        ),
    });
    target.loaded = true;
    delete target.nearby;
  }
  if (command === 'time' && best) {
    console.error('Timing it on a short made-up text.');
    const ask = createChat(target, { maxTokens: 100, patience: 180 });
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
          // These would do, but none is loaded. Naming one loads it.
          not_loaded: choice.cold.map(({ model: one, why: reason }) => ({
            id: one.key || one.id,
            url: one.server.url,
            why: reason,
          })),
          refused: refused.map(({ model: one, why: reason }) => ({
            id: one.id,
            url: one.server.url,
            why: reason,
          })),
          late: choice.late,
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
  if (choice.late.length && servers.length)
    console.error(`No answer in time from ${choice.late.join(', ')}.`);
  if (command === 'list' && servers.length)
    console.log(`${servers.map(describeServer).join('\n\n')}\n`);
  if (best && command === 'load') console.log(`${target.model} is loaded.`);
  else if (best && command !== 'time') console.log(describePick(choice));
  if (!best)
    console.error(
      describeNothing(
        choice,
        `model-hound ${command === 'time' ? 'time' : 'load'}`,
      ),
    );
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
