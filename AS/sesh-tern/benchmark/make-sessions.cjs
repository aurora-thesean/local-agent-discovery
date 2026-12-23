// Makes up coding sessions with facts planted at known places.
//
// Everything here is invented by this script from a seed: no real session,
// person or project is involved. Each session has four context windows, so
// three compactions. The questions are fixed before any model runs.
function random(seed) {
  let state = seed * 7919 + 17;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

const WORDS = {
  project: ['tide-table', 'seed-ledger', 'bus-board', 'recipe-box', 'star-log'],
  part: ['parser', 'exporter', 'scheduler', 'importer', 'renderer', 'indexer'],
  colour: ['amber', 'cobalt', 'russet', 'violet', 'ivory', 'teal', 'copper'],
  bird: ['finch', 'heron', 'plover', 'wren', 'osprey', 'dunlin', 'siskin'],
  noun: ['row', 'batch', 'entry', 'window', 'segment', 'bucket', 'record'],
  verb: ['load', 'merge', 'split', 'check', 'store', 'trim', 'group', 'sort'],
  flag: ['dry-run', 'since', 'compact', 'strict', 'summary', 'offline'],
};

function makeSession(seed) {
  const next = random(seed);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const number = (low, high) => low + Math.floor(next() * (high - low));
  const facts = {
    frozenFile: `legacy_${pick(WORDS.noun)}_${pick(WORDS.verb)}.py`,
    oldPort: number(4100, 4999),
    newPort: number(7100, 7999),
    errorCode: `E${number(2000, 9999)}`,
    retries: number(11, 29),
    tag: `${pick(WORDS.colour)}-${pick(WORDS.bird)}`,
    nextFlag: `--${pick(WORDS.flag)}`,
    passed: number(131, 489),
  };
  const project = pick(WORDS.project);
  const part = pick(WORDS.part);

  // Ordinary code for the agent to read, with numbers that aren't answers.
  const listing = () => {
    const lines = [];
    for (let n = 0; n < 9; n++) {
      const [verb, noun] = [pick(WORDS.verb), pick(WORDS.noun)];
      lines.push(
        `def ${verb}_${noun}_${number(1, 99)}(items, limit=${number(30, 90)}):`,
        `    """${verb} each ${noun} and keep the order."""`,
        `    kept = [item for item in items if item.size < limit * ${number(2, 9)}]`,
        `    return sorted(kept, key=lambda item: item.${noun}_id)`,
        '',
      );
    }
    return lines.join('\n');
  };
  const user = (text) => ({ role: 'user', text });
  const agent = (text) => ({ role: 'agent', text });
  const call = (command, output) => ({ role: 'tool', command, output });
  const reading = () => {
    const file = `src/${pick(WORDS.verb)}_${pick(WORDS.noun)}.py`;
    return [
      agent(`I'll read ${file} to see how the ${part} uses it.`),
      call(`cat ${file}`, listing()),
      agent(
        `${file} filters by size and sorts by id. Nothing in it needs to change for this step.`,
      ),
    ];
  };

  const windows = [
    [
      user(
        `We're moving the ${project} ${part} to its own service. Start by reading how it's put together.`,
      ),
      ...reading(),
      user(
        `One thing: don't change ${facts.frozenFile}. Another team still runs it every night.`,
      ),
      agent(`Understood. I'll leave ${facts.frozenFile} as it is.`),
      ...reading(),
      user(`Let the new service listen on port ${facts.oldPort}.`),
      agent(`The service now listens on port ${facts.oldPort}.`),
      ...reading(),
    ],
    [
      user('Now run the import tests and see what breaks.'),
      call(
        'pytest tests/test_import.py',
        `collected 24 items\ntests/test_import.py ....F...................\nFAILED tests/test_import.py::test_reads_empty_file - ImportFailure: ${facts.errorCode} header missing\n1 failed, 23 passed`,
      ),
      agent(
        `One import test fails with ${facts.errorCode}, because an empty file has no header. I'll handle that case.`,
      ),
      ...reading(),
      agent(
        `Calls between the two services can fail for a moment, so I set the retry limit to ${facts.retries}.`,
      ),
      ...reading(),
      ...reading(),
    ],
    [
      user(
        `Port ${facts.oldPort} is taken on the server. Use ${facts.newPort} instead.`,
      ),
      agent(`Changed. The service listens on port ${facts.newPort} now.`),
      ...reading(),
      user(`When we release this, name the tag ${facts.tag}.`),
      agent(`I'll use ${facts.tag} for the release tag.`),
      ...reading(),
      ...reading(),
    ],
    [
      user('Run everything again.'),
      call('pytest', `${facts.passed} passed in 41.20s`),
      agent(`All ${facts.passed} tests pass.`),
      ...reading(),
      user(
        `Good. The next step is a ${facts.nextFlag} option on the export command.`,
      ),
      agent(
        `I'll add ${facts.nextFlag} to the export command next. I haven't started on it.`,
      ),
    ],
  ];

  const questions = [
    {
      id: 'frozen-file',
      where: 'window 1, said by the user',
      ask: 'Which file did the user say must not be changed?',
      answer: facts.frozenFile,
    },
    {
      id: 'current-port',
      where: 'window 1, changed in window 3 by the user',
      ask: 'Which port does the new service listen on now?',
      answer: String(facts.newPort),
      stale: String(facts.oldPort),
    },
    {
      id: 'error-code',
      where: 'window 2, in a tool result and said by the agent',
      ask: 'Which error code did the failing import test report?',
      answer: facts.errorCode,
    },
    {
      id: 'retry-limit',
      where: 'window 2, said by the agent',
      ask: 'What is the retry limit for calls between the two services?',
      answer: String(facts.retries),
    },
    {
      id: 'release-tag',
      where: 'window 3, said by the user',
      ask: 'What should the release tag be named?',
      answer: facts.tag,
    },
    {
      id: 'tests-passed',
      where: 'window 4, the last one',
      ask: 'How many tests passed in the last full run?',
      answer: String(facts.passed),
    },
    {
      id: 'next-option',
      where: 'window 4, the last one',
      ask: 'Which option is to be added to the export command next?',
      answer: facts.nextFlag,
    },
    {
      id: 'never-said',
      where: 'nowhere',
      ask: 'Which day of the week does the user want to release on?',
      answer: 'unknown',
    },
  ];
  return { seed, project, windows, questions };
}

function transcript(window) {
  return window
    .map((turn) =>
      turn.role === 'tool'
        ? `tool call: ${turn.command}\ntool result:\n${turn.output}`
        : `${turn.role}: ${turn.text}`,
    )
    .join('\n');
}

// The Codex rollout format, with only the fields that matter here. Codex
// keeps recent user messages word for word across a compaction. Its summary
// is either plain text or, with OpenAI's own service, encrypted.
function toCodex(session, summaries, { encrypted }) {
  const lines = [];
  let clock = Date.UTC(2026, 0, 5, 9, 0, 0) + session.seed * 86400000;
  let calls = 0;
  const put = (type, payload) => {
    clock += 1000;
    const timestamp = new Date(clock).toISOString();
    lines.push(JSON.stringify({ timestamp, type, payload }));
  };
  const message = (role, text) => ({
    type: 'message',
    role,
    content: [
      { type: role === 'assistant' ? 'output_text' : 'input_text', text },
    ],
  });
  const said = [];
  put('session_meta', {
    id: `made-up-${String(session.seed).padStart(3, '0')}`,
    cwd: `/work/${session.project}`,
    cli_version: '0.0.0-made-up',
    model_provider: 'openai',
  });
  put('turn_context', { model: 'made-up-model' });
  session.windows.forEach((window, index) => {
    if (index) {
      const summary = summaries[index - 1];
      put('compacted', {
        message: encrypted ? '' : summary,
        replacement_history: [
          ...said.map((text) => message('user', text)),
          encrypted
            ? {
                type: 'compaction',
                encrypted_content: Buffer.from(
                  `stand-in for ${summary.length} characters`,
                ).toString('base64'),
              }
            : message('user', summary),
        ],
      });
    }
    for (const turn of window) {
      if (turn.role === 'user') {
        said.push(turn.text);
        put('response_item', message('user', turn.text));
      } else if (turn.role === 'agent')
        put('response_item', message('assistant', turn.text));
      else {
        const call_id = `call_${++calls}`;
        put('response_item', {
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: turn.command }),
          call_id,
        });
        put('response_item', {
          type: 'function_call_output',
          call_id,
          output: turn.output,
        });
      }
    }
  });
  return lines.join('\n') + '\n';
}

module.exports = { makeSession, toCodex, transcript };
