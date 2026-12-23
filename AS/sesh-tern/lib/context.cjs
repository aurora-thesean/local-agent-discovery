// Chooses what a model with a small window gets to see, and builds the
// summaries that a source kept to itself.
const { NAMESPACE } = require('./atif.cjs');
const { compactJson } = require('./read.cjs');

const RESULT_CHARS = 1500;
const ARGUMENT_CHARS = 600;
// Importers fill this in when a boundary carries no summary of its own.
const PLACEHOLDER = 'Conversation compacted';

// An estimate, since every model counts differently: about 3.6 characters to
// a token, and one token for each character outside ASCII.
function estimateTokens(value) {
  let wide = 0;
  for (const char of value) if (char.codePointAt(0) > 127) wide++;
  return Math.ceil((value.length - wide) / 3.6) + wide;
}

function clip(value, limit) {
  if (value.length <= limit) return value;
  const head = Math.ceil(limit * 0.7);
  const cut = value.length - limit;
  return `${value.slice(0, head)}\n[… ${cut} characters left out …]\n${value.slice(head + cut)}`;
}

function clipToTokens(value, tokens) {
  let result = value;
  for (let limit = tokens * 3; estimateTokens(result) > tokens; limit *= 0.8)
    result = clip(value, Math.floor(limit));
  return result;
}

const stepText = (step) =>
  (step.content || [])
    .map((part) => part.text)
    .filter(Boolean)
    .join('\n');

// The main line of work: the last trajectory that isn't a side branch, with
// everything it continues from in front of it.
function mainLine(doc) {
  const byId = new Map(doc.trajectories.map((entry) => [entry.id, entry]));
  const onMainLine = (entry) =>
    [undefined, 'fork', 'continuation'].includes(
      entry.trajectory.parent_reason,
    );
  const chain = [];
  let entry = doc.trajectories.findLast(onMainLine);
  while (entry && !chain.includes(entry)) {
    chain.unshift(entry);
    entry =
      entry.trajectory.parent_reason === 'continuation'
        ? byId.get(entry.trajectory.parent_trajectory_id)
        : undefined;
  }
  return chain;
}

// Splits the main line into context windows. Each one after the first opens
// with the compaction that started it.
function windowsOf(doc) {
  const windows = [{ opening: null, steps: [], kept: [] }];
  for (const { trajectory, steps } of mainLine(doc)) {
    const byId = new Map(steps.map((step) => [step.step_id, step]));
    for (const step of steps) {
      if (!step.compaction || step.compaction.boundary === 'append') {
        windows.at(-1).steps.push(step);
        continue;
      }
      const own = step.compaction.extensions?.[NAMESPACE] || {};
      windows.push({
        opening: step,
        steps: [],
        kept: [
          ...(own.kept_step_ids || []).map((id) =>
            stepText(byId.get(id) || {}),
          ),
          // Instructions meant for the original agent stay in the file only.
          ...(own.kept_text || [])
            .filter((message) => ['user', 'assistant'].includes(message.role))
            .map((message) => message.text),
        ].filter(Boolean),
      });
    }
    windows.agent = trajectory.agent?.name || windows.agent;
  }
  return windows;
}

function summaryOf(window) {
  const summary = window.opening?.compaction.summary;
  return summary && summary !== PLACEHOLDER ? summary : undefined;
}

// Tool calls become plain text: a model served without the original tools
// has no other way to read them.
function render(step) {
  if (step.source !== 'agent') {
    const value = stepText(step);
    if (!value) return [];
    return [
      {
        role: 'user',
        content: step.source === 'user' ? value : `[context] ${value}`,
      },
    ];
  }
  const calls = (step.actions || []).map(
    (action) =>
      `[called ${action.name}: ${clip(compactJson(action.arguments ?? {}), ARGUMENT_CHARS)}]`,
  );
  const results = (step.actions || [])
    .filter((action) => action.output?.length)
    .map((action) => {
      const output = action.output.map((part) => part.text || '').join('\n');
      const label = action.errored ? 'failed result' : 'result';
      return `[${label} of ${action.name}]\n${clip(output, RESULT_CHARS)}`;
    });
  const said = [stepText(step), ...calls].filter(Boolean).join('\n');
  return [
    ...(said ? [{ role: 'assistant', content: said }] : []),
    ...(results.length ? [{ role: 'user', content: results.join('\n') }] : []),
  ];
}

const sizeOf = (messages) =>
  messages.reduce(
    (sum, message) => sum + estimateTokens(message.content) + 4,
    0,
  );

// Many chat templates insist on turns that alternate, starting with the user.
function alternate(messages) {
  const merged = [];
  for (const message of messages) {
    const last = merged.at(-1);
    if (last?.role === message.role) last.content += `\n\n${message.content}`;
    else merged.push({ ...message });
  }
  const first = merged.findIndex((message) => message.role !== 'system');
  if (merged[first]?.role === 'assistant')
    merged.splice(first, 0, {
      role: 'user',
      content: '[earlier messages left out]',
    });
  return merged;
}

// Takes whole steps from the end until the budget is spent.
function newestThatFit(steps, budget) {
  const picked = [];
  let used = 0;
  for (const step of steps.toReversed()) {
    const messages = render(step);
    const size = sizeOf(messages);
    if (used + size > budget) break;
    used += size;
    picked.unshift({ step, messages });
  }
  return { picked, used };
}

// Builds the messages for the next model, within `budget` estimated tokens.
// With `lineage` off, compactions are ignored, as a flat conversion does.
function buildContext(doc, { budget, prompt, lineage = true }) {
  const windows = windowsOf(doc);
  const ask = { role: 'user', content: prompt };
  let left = budget - sizeOf([ask]);
  if (left < 200)
    throw new Error('--budget is too small to hold any of the session');

  if (!lineage) {
    const steps = windows.flatMap((window) => window.steps);
    const { picked, used } = newestThatFit(steps, left);
    return {
      messages: alternate([...picked.flatMap((entry) => entry.messages), ask]),
      report: {
        windows: windows.length,
        summary: 'ignored',
        kept_messages: 0,
        steps_included: picked.length,
        steps_total: steps.length,
        estimated_tokens: budget - left + used,
      },
    };
  }

  // The newest summary that can be read opens the context. Recorded steps then
  // fill it from the end, reaching back past a compaction when there's room.
  const from = Math.max(
    0,
    windows.findLastIndex((window) => summaryOf(window)),
  );
  const { opening } = windows[from];
  const own = opening?.compaction.extensions?.[NAMESPACE] || {};
  const steps = windows.flatMap((window) => window.steps);
  const unread = windows.length - 1 - from;

  const notes = [
    `This is the record of work that began in ${windows.agent || 'another agent'}.`,
  ];
  if (windows.length > 1)
    notes.push(
      `Its context was compacted ${windows.length - 1} time${windows.length === 2 ? '' : 's'}.`,
    );
  if (unread)
    notes.push(
      `The latest ${unread === 1 ? 'summary was' : `${unread} summaries were`} not readable outside that agent, so older messages may be missing here.`,
    );
  const summary = summaryOf(windows[from]);
  if (summary)
    notes.push(
      own.summary_state === 'rebuilt'
        ? `Summary of the earlier work, written afterwards by ${own.summary_model}:`
        : 'Summary of the earlier work, written by that agent:',
      clipToTokens(summary, Math.floor(left / 2)),
    );
  left -= sizeOf([{ content: notes.join('\n') }]);

  const { picked, used } = newestThatFit(steps, Math.floor(left * 0.8));
  left -= used;

  // What the source carried over word for word, unless it's already there.
  const shown = new Set(picked.map((entry) => stepText(entry.step)));
  const kept = [];
  for (const message of windows.at(-1).kept.toReversed()) {
    if (shown.has(message)) continue;
    const size = estimateTokens(message) + 4;
    if (size > left) continue;
    left -= size;
    kept.unshift(message);
  }
  if (kept.length)
    notes.push(
      'Earlier messages that the agent kept word for word:',
      ...kept.map((message) => `- ${message}`),
    );

  return {
    messages: alternate([
      { role: 'system', content: notes.join('\n') },
      ...picked.flatMap((entry) => entry.messages),
      ask,
    ]),
    report: {
      windows: windows.length,
      summary: summary ? own.summary_state || 'readable' : 'none',
      kept_messages: kept.length,
      steps_included: picked.length,
      steps_total: steps.length,
      estimated_tokens: budget - left,
    },
  };
}

const REBUILD_PROMPT = `Update the running summary of this work so that someone else can carry on from it.
Keep: the goal, every constraint or preference the user stated, decisions and the values they settled on, files and names, what was tried and what came of it, and what is left to do.
When something changed, keep the newest value and say that it replaced the old one.
Write only the summary, in short plain lines.`;

// Writes a summary for each compaction that has none, in order, with the
// model behind `ask`. Every summary starts from the one before it.
async function rebuild(doc, { ask, model, budget, onProgress = () => {} }) {
  const windows = windowsOf(doc);
  let previous = '';
  let written = 0;
  for (let index = 1; index < windows.length; index++) {
    const existing = summaryOf(windows[index]);
    if (existing) {
      previous = existing;
      continue;
    }
    // A window larger than the budget is folded in, one piece at a time.
    const room = Math.floor(budget * 0.7);
    const pieces = [[]];
    let used = 0;
    for (const step of windows[index - 1].steps) {
      const lines = render(step).map(
        (message) =>
          `${message.role}: ${clipToTokens(message.content, Math.floor(room / 2))}`,
      );
      const size = estimateTokens(lines.join('\n'));
      if (used + size > room && pieces.at(-1).length) {
        pieces.push([]);
        used = 0;
      }
      used += size;
      pieces.at(-1).push(...lines);
    }
    for (const piece of pieces) {
      if (!piece.length && previous) continue;
      const reply = await ask([
        {
          role: 'user',
          content: `${previous ? `Summary so far:\n${clipToTokens(previous, Math.floor(budget * 0.2))}\n\n` : ''}What happened next:\n${piece.join('\n')}\n\n${REBUILD_PROMPT}`,
        },
      ]);
      previous = reply.text;
    }
    const { compaction } = windows[index].opening;
    compaction.summary = previous;
    compaction.extensions = {
      ...compaction.extensions,
      [NAMESPACE]: {
        ...compaction.extensions?.[NAMESPACE],
        summary_state: 'rebuilt',
        summary_model: model,
      },
    };
    written++;
    onProgress(index, windows.length - 1);
  }
  return written;
}

// Adds the exchange as a new trajectory that points back at what it continues.
function appendContinuation(doc, { prompt, reply, model, report, now }) {
  const parent = mainLine(doc).at(-1);
  const base = `${parent.id.replace(/#open-\d+$/, '')}#open-`;
  let number = 1;
  while (doc.trajectories.some((entry) => entry.id === base + number)) number++;
  const at = now || new Date().toISOString();
  doc.trajectories.push({
    id: base + number,
    sessionId: parent.sessionId,
    trajectory: {
      parent_trajectory_id: parent.id,
      parent_reason: 'continuation',
      status: 'completed',
      agent: { name: 'sesh-tern', model: { name: model } },
      step_count: 2,
      first_step_id: 1,
      start_time: at,
      end_time: at,
      extensions: { [NAMESPACE]: { context: report } },
    },
    steps: [
      {
        step_id: 1,
        source: 'user',
        start_time: at,
        content: [{ type: 'text', text: prompt }],
      },
      {
        step_id: 2,
        source: 'agent',
        start_time: at,
        content: [
          ...(reply.reasoning
            ? [{ type: 'reasoning', reasoning: { text: reply.reasoning } }]
            : []),
          { type: 'text', text: reply.text },
        ],
      },
    ],
  });
  return base + number;
}

module.exports = {
  appendContinuation,
  buildContext,
  estimateTokens,
  rebuild,
  summaryOf,
  windowsOf,
};
