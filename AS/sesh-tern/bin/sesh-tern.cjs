#!/usr/bin/env node
// sesh-tern: carries a session across a long migration, from a closed coding
// agent to an open model that you run.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const atif = require('../lib/atif.cjs');
const { detect, readers } = require('../lib/read.cjs');
const {
  appendContinuation,
  buildContext,
  rebuild,
  summaryOf,
  windowsOf,
} = require('../lib/context.cjs');
const { choose, createChat } = require('../../model-hound/lib/index.cjs');
const {
  describeNothing,
  describePick,
} = require('../../model-hound/lib/explain.cjs');

const HELP = `sesh-tern: carry a coding agent's session to an open model that you run

Usage:
  sesh-tern show     <session>
  sesh-tern export   <session> --out <file.atif.jsonl>
  sesh-tern rebuild  <session> --out <file.atif.jsonl>
  sesh-tern continue <session> --out <file.atif.jsonl> [--prompt <text>]
  sesh-tern context  <session> [--prompt <text>] [--no-lineage]

<session> is a Codex rollout, a Claude Code session or an ATIF 2.0 file.

  show      Says what the session holds and what an open model can't read in it.
  export    Writes it as ATIF 2.0, an open format, with its compactions in place.
  rebuild   Has your model write the summaries that the source kept encrypted.
  continue  Sends the work to your model and adds the reply to the record.
  context   Prints the messages that continue would send, and sends nothing.

rebuild and continue find a model by themselves: one that's running on this
machine, or on another that you trusted with model-hound, with room for this
session. They say which one and why before anything is sent.

Options:
  --endpoint    Send the session's text to this server instead
  --model       Use this model instead
  --budget      Estimated tokens to send (default: what the model takes in, or
                6000 where that's not known)
  --max-tokens  Longest reply (default 800)
  --prompt      What to ask (default: where the work stands and what's next)
  --no-lineage  Ignore the compactions, to compare
  --json        Machine-readable output for show

Your session file is only read. --out never replaces a file.`;

// Token counts here are estimates, so some room is left over.
const MARGIN = 1.2;

const DEFAULT_PROMPT =
  'Carry on with this work. Say where it stands, then do the next step.';

async function load(file) {
  const format = await detect(file);
  if (format === 'atif') return atif.parse(fs.readFileSync(file, 'utf8'));
  return atif.fromSession(await readers[format](file));
}

function describe(doc) {
  const windows = windowsOf(doc);
  const states = {};
  for (const window of windows.slice(1)) {
    const own = window.opening.compaction.extensions?.[atif.NAMESPACE];
    const state =
      own?.summary_state || (summaryOf(window) ? 'readable' : 'missing');
    states[state] = (states[state] || 0) + 1;
  }
  const steps = windows.flatMap((window) => window.steps);
  const first = doc.trajectories[0]?.trajectory;
  return {
    agent: first?.agent?.name,
    model: first?.agent?.model?.name,
    windows: windows.length,
    summaries: states,
    steps: steps.length,
    user_messages: steps.filter((step) => step.source === 'user').length,
    tool_calls: steps.flatMap((step) => step.actions || []).length,
    continuations: doc.trajectories.filter(
      (entry) => entry.trajectory.parent_reason === 'continuation',
    ).length,
    not_carried: first?.extensions?.[atif.NAMESPACE]?.not_carried || {},
  };
}

function printDescription(info) {
  const list = (counts) =>
    Object.entries(counts)
      .map(([name, number]) => `${number} ${name}`)
      .join(', ') || 'none';
  console.log(`Agent:          ${info.agent || 'unknown'} (${info.model || 'model not recorded'})
Windows:        ${info.windows}
Summaries:      ${list(info.summaries)}
Steps:          ${info.steps}, with ${info.user_messages} user messages and ${info.tool_calls} tool calls
Continuations:  ${info.continuations}
Not carried:    ${list(info.not_carried)}`);
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      endpoint: { type: 'string' },
      model: { type: 'string' },
      prompt: { type: 'string', default: DEFAULT_PROMPT },
      budget: { type: 'string' },
      'max-tokens': { type: 'string', default: '800' },
      'no-lineage': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, file] = positionals;
  if (values.help || !command) return console.log(HELP);
  if (!['show', 'export', 'rebuild', 'continue', 'context'].includes(command))
    throw new Error(`Unknown command: ${command}. Try --help`);
  if (!file) throw new Error(`${command} needs a session file. Try --help`);
  const required = {
    export: ['out'],
    rebuild: ['out'],
    continue: ['out'],
  };
  for (const name of required[command] || [])
    if (!values[name]) throw new Error(`${command} needs --${name}`);
  let budget = Number(values.budget ?? 6000);
  const maxTokens = Number(values['max-tokens']);
  if (!(budget > 0) || !(maxTokens > 0))
    throw new Error('--budget and --max-tokens take a number above 0');
  if (values.out && fs.existsSync(values.out))
    throw new Error(`${values.out} already exists. Choose another --out`);

  const doc = await load(path.resolve(file));
  const { prompt } = values;
  const lineage = !values['no-lineage'];

  if (command === 'show') {
    const info = describe(doc);
    return values.json
      ? console.log(JSON.stringify(info, null, 2))
      : printDescription(info);
  }
  if (command === 'context') {
    const { messages, report } = buildContext(doc, { budget, prompt, lineage });
    console.error(JSON.stringify(report));
    return console.log(JSON.stringify(messages, null, 2));
  }
  if (command === 'export') {
    atif.write(values.out, doc);
    console.log(`Wrote ${values.out}`);
    return printDescription(describe(doc));
  }

  // Room for the whole session, if there's a model that has it.
  const whole = buildContext(doc, { budget: 1e9, prompt, lineage });
  const wanted = Math.ceil(whole.report.estimated_tokens * MARGIN) + maxTokens;
  const choice = await choose({
    endpoint: values.endpoint,
    model: values.model,
    context: Math.max(4096, wanted),
  });
  if (!choice.best) throw new Error(describeNothing(choice));
  const { target } = choice;
  console.error(describePick(choice));
  if (!values.budget && target.context)
    budget = Math.max(500, Math.floor((target.context - maxTokens) / MARGIN));
  const ask = createChat(target, { maxTokens });
  console.error(`Sending session text to ${new URL(target.url).host}`);
  if (command === 'rebuild') {
    const written = await rebuild(doc, {
      ask,
      model: target.model,
      budget,
      onProgress: (done, total) =>
        console.error(`  summary for compaction ${done} of ${total}`),
    });
    atif.write(values.out, doc);
    return console.log(`Rebuilt ${written} summaries. Wrote ${values.out}`);
  }
  const { messages, report } = buildContext(doc, { budget, prompt, lineage });
  const reply = await ask(messages);
  const id = appendContinuation(doc, {
    prompt,
    reply,
    model: target.model,
    report,
  });
  atif.write(values.out, doc);
  console.log(reply.text);
  console.error(`\nAdded ${id} to the record. Wrote ${values.out}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`sesh-tern: ${error.message}`);
  process.exitCode = 1;
});
