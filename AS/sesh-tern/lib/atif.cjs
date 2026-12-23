// Writes and reads ATIF 2.0 "trajectories" files (.atif.jsonl).
// Format: https://github.com/harbor-framework/atif/blob/main/spec/v2.0/SPEC.md
const fs = require('node:fs');

const NAMESPACE = 'io.github.tools-of.sesh-tern';

const text = (value) => ({ type: 'text', text: value });
const isAgentItem = (item) =>
  ['agent', 'reasoning', 'call'].includes(item.kind);

function clean(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  );
}

// Turns the flat item list into numbered steps. One agent step holds what the
// model said and the calls it made, up to the point where it speaks again
// after seeing a result.
function toSteps(items) {
  const steps = [];
  const actions = new Map();
  let open = null;
  let answered = false;
  let windowStart = 1;

  const push = (step) => {
    step.step_id = steps.length + 1;
    steps.push(step);
    return step;
  };

  for (const item of items) {
    if (isAgentItem(item)) {
      const sameTurn = item.turn && open?.turn === item.turn;
      if (!open || (answered && !sameTurn)) {
        open = {
          turn: item.turn,
          step: push(
            clean({ source: 'agent', start_time: item.at, content: [] }),
          ),
        };
        answered = false;
      }
      const { step } = open;
      if (item.at) step.end_time = item.at;
      if (item.kind === 'agent') step.content.push(text(item.text));
      else if (item.kind === 'reasoning')
        step.content.push({
          type: 'reasoning',
          reasoning: clean({
            text: item.text,
            summarized: item.summarized,
          }),
        });
      else {
        // Ids must be unique in the file, and some harnesses reuse them.
        let id = item.id || `call-${steps.length}-${actions.size + 1}`;
        for (let n = 2; actions.has(id); n++) id = `${item.id}#${n}`;
        const action = clean({
          action_id: id,
          type: 'tool',
          name: item.name || 'tool',
          arguments: item.args,
          start_time: item.at,
        });
        actions.set(id, action);
        if (item.id) actions.set(`latest:${item.id}`, action);
        (step.actions ||= []).push(action);
        step.content.push({ type: 'action', action_id: id });
      }
      continue;
    }
    if (item.kind === 'result') {
      const action = actions.get(`latest:${item.id}`);
      if (action) {
        action.output = [text(item.text)];
        if (item.at) action.end_time = item.at;
        if (item.failed) action.errored = true;
        answered = true;
      } else {
        open = null;
        push(
          clean({
            source: 'system',
            start_time: item.at,
            content: [text(item.text)],
          }),
        );
      }
      continue;
    }
    open = null;
    answered = false;
    if (item.kind !== 'compaction') {
      push(
        clean({
          source: item.kind,
          start_time: item.at,
          content: [text(item.text)],
        }),
      );
      continue;
    }
    // The compacted range starts at the previous compaction, whose summary
    // was itself part of the context being compacted.
    const last = steps.length;
    const step = push(
      clean({
        source: 'system',
        start_time: item.at,
        compaction: clean({
          trigger: item.trigger,
          boundary: 'replace',
          step_id_start: last ? windowStart : undefined,
          step_id_end: last || undefined,
          summary: item.summary,
          tokens_before: item.tokensBefore,
        }),
      }),
    );
    // Messages the harness carried over word for word usually exist already.
    const seen = new Map(
      steps
        .filter((earlier) => earlier.source === 'user')
        .map((earlier) => [earlier.content?.[0]?.text, earlier.step_id]),
    );
    const kept = item.kept || [];
    step.compaction.extensions = {
      [NAMESPACE]: clean({
        summary_state: item.summaryState,
        kept_step_ids: kept
          .filter((message) => seen.has(message.text))
          .map((message) => seen.get(message.text)),
        kept_text: kept
          .filter((message) => !seen.has(message.text))
          .map((message) => clean(message)),
      }),
    };
    windowStart = step.step_id;
  }
  return steps;
}

function fromSession(session) {
  const steps = toSteps(session.items);
  const id = session.id || 'session';
  const times = steps.flatMap((step) => [step.start_time, step.end_time]);
  const known = times.filter(Boolean).sort();
  return {
    meta: { schema_version: 'ATIF-v2.0', document_type: 'trajectories' },
    trajectories: [
      {
        id,
        trajectory: clean({
          agent: clean({
            name: session.harness,
            version: session.version,
            model: session.model
              ? clean({ name: session.model, provider: session.provider })
              : undefined,
          }),
          environments: session.cwd ? [{ cwd: session.cwd }] : undefined,
          step_count: steps.length,
          first_step_id: steps.length ? 1 : undefined,
          start_time: known[0],
          end_time: known.at(-1),
          extensions: { [NAMESPACE]: { not_carried: session.lost } },
        }),
        steps,
      },
    ],
    other: [],
  };
}

function parse(source) {
  const doc = { meta: null, trajectories: [], other: [] };
  const byId = new Map();
  for (const [index, line] of source.split('\n').entries()) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error(`ATIF line ${index + 1} isn't valid JSON`);
    }
    if (record.type === 'meta') doc.meta = record.meta;
    else if (record.type === 'trajectory') {
      const entry = {
        id: record.trajectory_id,
        sessionId: record.session_id,
        trajectory: record.trajectory,
        steps: [],
      };
      byId.set(entry.id, entry);
      doc.trajectories.push(entry);
    } else if (record.type === 'step') {
      const owner = byId.get(record.trajectory_id);
      if (!owner)
        throw new Error(`ATIF line ${index + 1} has no trajectory before it`);
      owner.steps.push(record.step);
    } else doc.other.push(record);
  }
  if (doc.meta?.document_type !== 'trajectories')
    throw new Error(
      'This is an ATIF event stream. Run `atif consolidate` on it first',
    );
  return doc;
}

function serialize(doc) {
  const rows = [{ type: 'meta', meta: doc.meta }];
  rows.push(...doc.other.filter((record) => record.type === 'session'));
  for (const { id, sessionId, trajectory, steps } of doc.trajectories) {
    const owner = clean({ session_id: sessionId, trajectory_id: id });
    rows.push({ type: 'trajectory', ...owner, trajectory });
    for (const step of steps) rows.push({ type: 'step', ...owner, step });
  }
  rows.push(...doc.other.filter((record) => record.type !== 'session'));
  return rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
}

// Refuses to replace a file that is already there.
function write(file, doc) {
  try {
    fs.writeFileSync(file, serialize(doc), { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error(`${file} already exists. Choose another --out`);
    throw error;
  }
}

module.exports = { NAMESPACE, clean, fromSession, parse, serialize, write };
