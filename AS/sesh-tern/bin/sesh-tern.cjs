#!/usr/bin/env node
// sesh-tern: carries work that began in Codex on in a model that you run.
const fs = require('node:fs');
const { choose } = require('../../model-hound/lib/index.cjs');
const { ready } = require('../../model-hound/lib/chat.cjs');
const {
  describeLoad,
  describeNothing,
  describePick,
  describeWait,
} = require('../../model-hound/lib/explain.cjs');
const { UUID, codexHome, findSession } = require('../lib/find.cjs');
const { makeCopy, readSession } = require('../lib/copy.cjs');
const { probe } = require('../lib/probe.cjs');
const { startRelay } = require('../lib/relay.cjs');
const {
  findCodex,
  newId,
  putCopy,
  run,
  settings,
  windowOf,
} = require('../lib/start.cjs');

const HELP = `sesh-tern: carry on, on a model that you run, with work that began in Codex

Usage:
  sesh-tern [session] ["what to do next"] [options] [-- options for Codex]

  sesh-tern                              the newest session from this folder
  sesh-tern "Write the tests next"       the same, with the next step
  sesh-tern 0199a213 "Write the tests"   another session, by its id or file

It finds a loaded model that calls tools and has room for the session, starts
Codex's own fork of the session on it, and does the next step. In a terminal
that's Codex as you know it. Without one it's "codex exec", which writes in the
session's folder only.

Options:
  --endpoint <url>   Use this model server
  --model <name>     Use this model, and load it if it isn't loaded
  --load             Allow it to load a model when none that fits is loaded
  --wait <minutes>   How long to wait for loading (default 30)
  --read-only        Codex may read files and change none
  --codex <file>     Use this Codex
  --dry-run          Say what would happen and start nothing
  --help

Your session is only read. Codex gets a copy, which is deleted afterwards, and
keeps the fork among its own sessions.`;

const NEXT = 'Carry on with this work and do the next step.';

// Codex's own word on this doesn't reach every model.
const READ_ONLY =
  "Commands can read files here but can't change any. Give your answer in words.";

// Codex's instructions and tools, the model's thinking and its answer.
const ROOM = 6000;
// Token counts are estimates.
const MARGIN = 1.15;
// For a server that doesn't say how much its model takes in.
const UNKNOWN = 8192;

function readArguments(args) {
  const options = { wait: '30' };
  const words = [];
  const split = args.indexOf('--');
  const own = split < 0 ? args : args.slice(0, split);
  options.rest = split < 0 ? [] : args.slice(split + 1);
  for (let at = 0; at < own.length; at++) {
    const [name, ...value] = own[at].split('=');
    if (['--endpoint', '--model', '--codex', '--wait'].includes(name)) {
      options[name.slice(2)] = value.length ? value.join('=') : own[++at];
      if (!options[name.slice(2)]) throw new Error(`${name} needs a value`);
    } else if (own[at] === '--dry-run') options.dryRun = true;
    else if (own[at] === '--load') options.load = true;
    else if (own[at] === '--read-only') options.readOnly = true;
    else if (own[at] === '--help' || own[at] === '-h') options.help = true;
    else if (/^--?\w/.test(own[at]) && !own[at].includes(' '))
      throw new Error(`Unknown option: ${own[at]}. Try --help`);
    else words.push(own[at]);
  }
  // A session is a file or an id. Anything else is what to do next.
  const isSession = (word) =>
    UUID.test(word) ||
    /^[0-9a-f]{8,}$/i.test(word) ||
    /\.jsonl(\.zst)?$/.test(word);
  if (words.length && isSession(words[0])) options.session = words.shift();
  if (words.length > 1)
    throw new Error('Put what to do next in quotation marks');
  if (!(Number(options.wait) > 0))
    throw new Error('--wait takes a number above 0');
  options.next = words[0] || NEXT;
  return options;
}

const say = (text) => console.error(text);

async function main(args) {
  const options = readArguments(args);
  if (options.help) return console.log(HELP);
  const home = codexHome();
  const codex = findCodex(options.codex);
  const session = readSession(
    findSession(options.session, process.cwd(), home),
    home,
  );
  const { id, cwd } = session.meta;
  const folder = fs.existsSync(cwd) ? cwd : process.cwd();
  say(`Session ${id}, about ${session.tokens} tokens, from ${cwd}`);
  if (folder !== cwd) say(`That folder is gone, so Codex works in ${folder}`);
  const lost = Object.entries(session.dropped);
  if (lost.length)
    say(`Left out: ${lost.map(([what, n]) => `${n} ${what}`).join(', ')}`);

  const choice = await choose({
    endpoint: options.endpoint,
    model: options.model,
    context: Math.ceil(session.tokens * MARGIN) + ROOM,
    least: ROOM,
    tools: true,
    load: options.load,
  });
  if (!choice.best) throw new Error(describeNothing(choice, 'sesh-tern'));
  const { target } = choice;
  say(describePick(choice));

  const model = options.dryRun
    ? target.model
    : await ready(target, {
        minutes: Number(options.wait),
        onLoad: (load) => say(describeLoad(load)),
        onWait: (load) => say(describeWait(load)),
      });
  if (!options.dryRun)
    say('Asking the model three small made-up questions first');
  const { wordsReach, laterInstructions } = options.dryRun
    ? { wordsReach: null, laterInstructions: true }
    : await probe({ url: target.url, model });
  const known = await windowOf({ ...target, model });
  const window = known || UNKNOWN;
  if (!known && !options.dryRun)
    say(
      `The server doesn't say how much the model takes in. Counting on ${UNKNOWN} tokens`,
    );
  if (known && known < ROOM)
    throw new Error(
      `${model} is loaded with room for ${known} tokens, and Codex needs ${ROOM} at least.${target.kind === 'Ollama' ? ' Set OLLAMA_CONTEXT_LENGTH=32768 and start Ollama again' : ''}`,
    );
  if (wordsReach === false)
    say(
      "This server drops what an agent says next to a tool call. The copy has those words in the tool's result instead",
    );

  if (!laterInstructions)
    say(
      "This model's chat template refuses instructions after the start, so they reach it as the user's words",
    );

  const copyId = newId();
  const copy = makeCopy(session, {
    id: copyId,
    room: Math.floor((window - ROOM) / MARGIN),
    wordsReach: wordsReach !== false,
  });
  if (!copy.fits)
    say(
      session.recent
        ? `The model takes in ${window} tokens, so it gets the session from its last readable summary on`
        : `The model takes in ${window} tokens, so Codex summarises the session first, and may leave out the oldest part`,
    );

  const terminal = process.stdin.isTTY && process.stdout.isTTY;
  const readOnly = options.readOnly || (!terminal && session.readOnly);
  const commandFor = (base) => [
    ...codex,
    ...(terminal ? ['fork'] : ['exec', 'fork', '--skip-git-repo-check']),
    ...settings({ target, model, window, base }),
    // In a terminal the person's own settings hold, unless they said otherwise.
    ...(terminal && !options.readOnly
      ? []
      : ['-c', `sandbox_mode="${readOnly ? 'read-only' : 'workspace-write'}"`]),
    ...options.rest,
    copyId,
    readOnly ? `${options.next}\n\n${READ_ONLY}` : options.next,
  ];
  if (options.dryRun)
    return console.log(
      commandFor()
        .map((part) =>
          /^[\w./:@=-]+$/.test(part) ? part : JSON.stringify(part),
        )
        .join(' '),
    );
  say(`Session text goes to ${new URL(target.url).host} and nowhere else`);
  const file = putCopy(copy.lines, copyId, home);
  let relay;
  try {
    if (!laterInstructions) relay = await startRelay(target.url);
    const [command, ...rest] = commandFor(relay?.url);
    process.exitCode = await run(command, rest, { cwd: folder });
  } finally {
    relay?.stop();
    fs.rmSync(file, { force: true });
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`sesh-tern: ${error.message}`);
  process.exitCode = 1;
});
