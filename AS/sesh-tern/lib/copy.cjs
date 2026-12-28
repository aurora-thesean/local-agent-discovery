// Makes a copy of a Codex session that a local model can be given. The
// original is only read.
const path = require('node:path');
const { codexHome, logs, readLog } = require('./find.cjs');

// The events that say how the conversation went. Token counts and settings
// belong to the old model.
const EVENTS = new Set([
  'user_message',
  'agent_message',
  'task_started',
  'task_complete',
  'turn_started',
  'turn_complete',
  'turn_aborted',
  'thread_rolled_back',
]);

// Codex writes these again, for the new model, when it forks.
const OWN_WORDS = /^\s*(?:<environment_context>|# AGENTS\.md instructions)/;

const textOf = (item) =>
  (item.content || []).map((part) => part.text || '').join('');

const noPictures = (parts) =>
  parts.map((part) =>
    part.type === 'input_image'
      ? { type: 'input_text', text: '(A picture was here.)' }
      : part,
  );

// One record as every server with /v1/responses knows it, or null.
function translate(item, dropped) {
  const drop = (what) => {
    dropped[what] = (dropped[what] || 0) + 1;
    return null;
  };
  const {
    encrypted_content: _sealed,
    internal_chat_message_metadata_passthrough: _internal,
    namespace,
    ...plain
  } = item;
  const name = namespace ? `${namespace}${item.name}` : item.name;
  const output = Array.isArray(item.output)
    ? noPictures(item.output)
    : item.output;
  switch (item.type) {
    case 'message':
      if (item.role === 'developer' || item.role === 'system') return null;
      if (item.role === 'user' && OWN_WORDS.test(textOf(item))) return null;
      return { ...plain, content: noPictures(item.content || []) };
    case 'function_call':
      return { ...plain, name };
    case 'custom_tool_call': {
      const { input, status: _status, ...rest } = plain;
      return {
        ...rest,
        type: 'function_call',
        name,
        arguments: JSON.stringify({ input }),
      };
    }
    case 'function_call_output':
    case 'custom_tool_call_output':
      return item.call_id
        ? {
            type: 'function_call_output',
            call_id: item.call_id,
            output,
          }
        : drop('tool results without a call');
    case 'local_shell_call':
      return item.call_id
        ? {
            type: 'function_call',
            call_id: item.call_id,
            name: 'shell',
            arguments: JSON.stringify(item.action || {}),
          }
        : drop('tool calls without an id');
    case 'reasoning':
      return drop('sealed or private thoughts');
    case 'compaction':
    case 'compaction_summary':
    case 'context_compaction':
      return drop('sealed summaries');
    default:
      return drop(`${String(item.type).replaceAll('_', ' ')} records`);
  }
}

const isSealed = (item) =>
  /compaction/.test(item.type) || Boolean(item.encrypted_content);

// A summary that any model can read, or null.
function readableSummary({ message, replacement_history: kept }) {
  if (kept?.length) return kept.some(isSealed) ? null : { message, kept };
  return message ? { message, kept: null } : null;
}

// Some chat templates leave out what an agent says next to a tool call. In a
// tool's result the words always arrive.
function moveWords(lines) {
  const outputs = new Map();
  for (const { payload } of lines)
    if (payload.type === 'function_call_output')
      outputs.set(payload.call_id, payload);
  let said = [];
  const moved = new Set();
  for (const line of lines) {
    const { payload } = line;
    if (line.type !== 'response_item') continue;
    if (payload.type === 'message' && payload.role === 'assistant') {
      said.push(line);
      continue;
    }
    const result =
      payload.type === 'function_call' && outputs.get(payload.call_id);
    if (result && said.length) {
      const words = `(The agent said before this: ${said.map((one) => textOf(one.payload)).join(' ')})`;
      result.output = Array.isArray(result.output)
        ? [{ type: 'input_text', text: words }, ...result.output]
        : `${words}\n${result.output}`;
      for (const one of said) moved.add(one);
    }
    said = [];
  }
  return lines.filter((line) => !moved.has(line));
}

const parse = (bytes) =>
  bytes
    .toString()
    .split('\n')
    .flatMap((line) => {
      try {
        return line.trim() ? [JSON.parse(line)] : [];
      } catch {
        // The last line of a log can be cut off.
        return [];
      }
    });

// A fork can be stored as "everything up to here in that other log".
function readWhole(file, home = codexHome(), depth = 0) {
  const lines = parse(readLog(file));
  const base = lines[0]?.payload?.history_base;
  if (!base) return lines;
  const parent = [...logs(home)].find((one) =>
    path.basename(one).includes(base.thread_id),
  );
  if (!parent || depth > 20)
    throw new Error(
      `${file} builds on session ${base.thread_id}, which is gone`,
    );
  const before = readWhole(parent, home, depth + 1);
  const own = parse(readLog(parent).subarray(0, base.end_byte_offset)).length;
  const inherited = before.length - parse(readLog(parent)).length;
  return [lines[0], ...before.slice(1, inherited + own), ...lines.slice(1)];
}

// About 3.6 characters to a token.
const tokensIn = (lines) =>
  Math.ceil(
    lines
      .filter(
        (line) => line.type !== 'event_msg' && line.type !== 'session_meta',
      )
      .reduce((sum, line) => sum + JSON.stringify(line.payload).length, 0) /
      3.6,
  );

function readSession(file, home) {
  const source = readWhole(file, home);
  const meta = source[0]?.type === 'session_meta' ? source[0].payload : null;
  if (!meta?.id)
    throw new Error(
      `${file} isn't a Codex session. Codex can only fork its own`,
    );
  const dropped = {};
  const lines = [];
  for (const { timestamp, type, payload } of source.slice(1)) {
    if (type === 'event_msg' && EVENTS.has(payload.type))
      lines.push({ timestamp, type, payload });
    if (type === 'response_item') {
      const item = translate(payload, dropped);
      if (item) lines.push({ timestamp, type, payload: item });
    }
    if (type === 'compacted') {
      const summary = readableSummary(payload);
      if (summary)
        lines.push({
          timestamp,
          type,
          payload: {
            message: summary.message || '',
            ...(summary.kept && {
              replacement_history: summary.kept
                .map((item) => translate(item, {}))
                .filter(Boolean),
            }),
          },
        });
    }
  }
  const whole = lines.filter((line) => line.type !== 'compacted');
  const last = lines.findLastIndex((line) => line.type === 'compacted');
  const turn = source.findLast((line) => line.type === 'turn_context')?.payload;
  return {
    file,
    meta,
    dropped,
    whole,
    // From the newest readable summary on, for when the whole doesn't fit.
    recent: last < 0 ? null : lines.slice(last),
    readOnly: turn?.sandbox_policy?.type === 'read-only',
    tokens: tokensIn(whole),
  };
}

// The lines of the copy. Without its settings, Codex writes those anew.
function makeCopy(session, { id, room, wordsReach }) {
  const fits = session.tokens <= room;
  const chosen = structuredClone(
    fits || !session.recent ? session.whole : session.recent,
  );
  const { cwd, timestamp, git } = session.meta;
  const lines = [
    {
      timestamp,
      type: 'session_meta',
      payload: {
        id,
        session_id: id,
        timestamp,
        cwd,
        originator: 'sesh-tern',
        cli_version: '0.0.0',
        source: 'cli',
        model_provider: 'openai',
        base_instructions: null,
        history_mode: 'legacy',
        ...(git && { git }),
      },
    },
    ...(wordsReach ? chosen : moveWords(chosen)),
  ];
  return { lines, fits, tokens: tokensIn(chosen) };
}

module.exports = { makeCopy, readSession };
