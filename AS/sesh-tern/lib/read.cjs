// Reads a native session file into one ordered list of plain items.
//
// Item kinds: user, system, agent, reasoning, call, result, compaction.
// Whatever a reader can't carry is counted in `lost`, never dropped silently.
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

// The first line Codex puts in front of a summary it wrote in plain text.
const CODEX_SUMMARY_PREFIX =
  'Another language model started to solve this problem and produced a summary';

// What sesh-nautilus puts in front of a message that Codex kept.
const NAUTILUS_PREFIX = '[sesh-nautilus: verbatim content';

// Context that Codex puts in the user's place itself: the project's AGENTS.md
// and blocks in tags such as <environment_context>. HTML that a person pasted
// has no underscore in its tags.
const isInjected = (text) =>
  /^(# AGENTS\.md|<[a-z]+_[a-z_]+[ >]|<(tools|skill|permissions instructions)>)/.test(
    text,
  );

function count(lost, key, n = 1) {
  if (n > 0) lost[key] = (lost[key] || 0) + n;
}

function compactJson(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === 'object' && !Array.isArray(value))
        return value;
    } catch {
      // Freeform tools send plain text, which is kept as it is below.
    }
  }
  return raw === undefined || raw === null ? {} : { input: raw };
}

// Joins the text parts of a content list and counts the parts that aren't text.
function textOf(content, lost) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const texts = [];
  for (const part of content) {
    if (typeof part?.text === 'string') texts.push(part.text);
    else if (/image/.test(part?.type || '')) count(lost, 'images');
    else if (/audio/.test(part?.type || '')) count(lost, 'audio clips');
    else if (part) count(lost, 'other content parts');
  }
  return texts.join('\n');
}

async function readLines(file, onRecord, lost) {
  const lines = readline.createInterface({
    input: fs.createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      count(lost, 'unreadable lines');
      continue;
    }
    if (record && typeof record === 'object') onRecord(record);
  }
}

// ---- Codex ----------------------------------------------------------------

function codexCompaction(payload, lost) {
  const history = payload.replacement_history || [];
  const kept = [];
  let summary = typeof payload.message === 'string' ? payload.message : '';
  let sealed = false;
  for (const item of history) {
    if (item.type === 'message') {
      const text = textOf(item.content, lost);
      if (!text) continue;
      if (text.startsWith(CODEX_SUMMARY_PREFIX)) summary = summary || text;
      else if (text !== summary)
        kept.push({ role: isInjected(text) ? 'system' : item.role, text });
    } else if (/compaction/.test(item.type || '') && item.encrypted_content) {
      sealed = true;
    }
  }
  if (!summary && sealed) count(lost, 'encrypted summaries');
  return {
    kind: 'compaction',
    trigger: 'limit',
    summary: summary || undefined,
    summaryState: summary ? 'readable' : sealed ? 'encrypted' : 'missing',
    kept,
  };
}

async function readCodex(file) {
  const lost = {};
  const session = { harness: 'codex', items: [], lost };
  // Where each user turn starts, so a rollback can remove whole turns.
  let turnStarts = [];
  let contextTokens;

  await readLines(
    file,
    (record) => {
      const payload = record.payload || {};
      const at = record.timestamp;
      const add = (item) => session.items.push({ at, ...item });

      if (record.type === 'session_meta') {
        // A fork repeats its parent's header, so the first one wins.
        if (session.id) return;
        session.id = payload.id;
        session.cwd = payload.cwd;
        session.version = payload.cli_version;
        session.provider = payload.model_provider;
      } else if (record.type === 'turn_context') {
        session.model = payload.model || session.model;
      } else if (record.type === 'compacted') {
        add({ ...codexCompaction(payload, lost), tokensBefore: contextTokens });
      } else if (record.type === 'event_msg') {
        if (payload.type === 'token_count')
          contextTokens =
            payload.info?.last_token_usage?.input_tokens ?? contextTokens;
        if (payload.type === 'thread_rolled_back') {
          const from = turnStarts.at(-payload.num_turns) ?? turnStarts[0];
          if (from !== undefined) {
            session.items.length = from;
            count(lost, 'rolled-back turns', payload.num_turns);
            turnStarts = turnStarts.filter((start) => start < from);
          }
        }
      } else if (record.type === 'response_item') {
        const type = payload.type || '';
        if (type === 'message') {
          const text = textOf(payload.content, lost);
          if (!text) return;
          const kind =
            { user: 'user', assistant: 'agent' }[payload.role] || 'system';
          const injected = kind === 'user' && isInjected(text);
          if (kind === 'user' && !injected)
            turnStarts.push(session.items.length);
          add({ kind: injected ? 'system' : kind, text });
        } else if (type === 'reasoning') {
          const text = [...(payload.summary || []), ...(payload.content || [])]
            .map((part) => part.text)
            .filter(Boolean)
            .join('\n');
          if (text) add({ kind: 'reasoning', text, summarized: true });
          else if (payload.encrypted_content)
            count(lost, 'encrypted reasoning items');
        } else if (/_call$/.test(type)) {
          add({
            kind: 'call',
            id: payload.call_id || payload.id,
            name: payload.name || type.replace(/_call$/, ''),
            args: parseArguments(
              payload.arguments ?? payload.input ?? payload.action,
            ),
          });
        } else if (/_call_output$/.test(type)) {
          add({
            kind: 'result',
            id: payload.call_id,
            text:
              typeof payload.output === 'string'
                ? payload.output
                : textOf(payload.output, lost) ||
                  textOf(payload.output?.content, lost),
          });
        } else {
          count(lost, `other records (${type || 'untyped'})`);
        }
      }
    },
    lost,
  );
  return session;
}

// ---- Claude Code ----------------------------------------------------------

// Follows parent links back from the last message, so branches the person
// abandoned are left out. Parallel tool calls also look like branches: their
// slices share a message id and their results name a kept call. Records of
// other kinds are links in the chain too, so they're followed but not returned.
function claudeMainLine(records, lost) {
  const isTurn = (record) => ['user', 'assistant'].includes(record.type);
  const byId = new Map(records.map((record) => [record.uuid, record]));
  const onLine = new Set();
  let brokenAt = -1;
  let current = records.findLast(isTurn);
  while (current && !onLine.has(current.uuid)) {
    onLine.add(current.uuid);
    const parent = current.parentUuid || current.logicalParentUuid;
    if (!parent) break;
    if (!byId.has(parent)) {
      // The link points outside this file. Everything before it stays.
      brokenAt = records.indexOf(current);
      break;
    }
    current = byId.get(parent);
  }
  const messageIds = new Set();
  const callIds = new Set();
  const note = (record) => {
    if (record.message?.id) messageIds.add(record.message.id);
    for (const part of [].concat(record.message?.content || []))
      if (part?.type === 'tool_use') callIds.add(part.id);
  };
  for (const record of records) if (onLine.has(record.uuid)) note(record);
  return records.filter((record, index) => {
    if (!isTurn(record) && record.type !== 'system') return false;
    if (onLine.has(record.uuid) || index < brokenAt) return true;
    // sesh-nautilus adds its boundaries by position, without parent links.
    if (record.parentUuid === undefined) return true;
    if (record.message?.id && messageIds.has(record.message.id)) {
      note(record);
      return true;
    }
    const parts = [].concat(record.message?.content || []);
    if (parts.some((part) => callIds.has(part?.tool_use_id))) return true;
    if (isTurn(record)) count(lost, 'messages on abandoned branches');
    return false;
  });
}

async function readClaude(file) {
  const lost = {};
  const session = { harness: 'claude-code', items: [], lost };
  const records = [];
  await readLines(
    file,
    (record) => {
      if (record.isSidechain) return count(lost, 'subagent messages');
      if (!session.id && record.sessionId) session.id = record.sessionId;
      if (!session.cwd && record.cwd) session.cwd = record.cwd;
      if (record.version) session.version = record.version;
      if (record.uuid) records.push(record);
    },
    lost,
  );

  let boundary = null;
  for (const record of claudeMainLine(records, lost)) {
    const add = (item) => session.items.push({ at: record.timestamp, ...item });
    const content = record.message?.content;

    if (record.type === 'system') {
      if (record.subtype !== 'compact_boundary') continue;
      const meta = record.compactMetadata || {};
      const sealed = (meta.opaqueContentCount || 0) > 0;
      add({
        kind: 'compaction',
        trigger: meta.trigger === 'manual' ? 'manual' : 'limit',
        tokensBefore: meta.preTokens ?? meta.preTokensEstimate,
        summaryState: sealed ? 'encrypted' : 'missing',
        kept: [],
      });
      boundary = session.items.at(-1);
      if (sealed) count(lost, 'encrypted summaries');
    } else if (record.isCompactSummary) {
      if (!boundary) add({ kind: 'compaction', trigger: 'limit', kept: [] });
      Object.assign(session.items.at(-1), {
        summary: textOf(content, lost),
        summaryState: 'readable',
      });
      boundary = null;
    } else if (boundary && textOf(content, {}).startsWith(NAUTILUS_PREFIX)) {
      const text = textOf(content, lost);
      boundary.kept.push({
        role: text.match(/^[^\]]*role=(\w+)\]/)?.[1] || 'user',
        text: text.replace(/^.*\n\n/, ''),
      });
    } else if (record.type === 'user') {
      boundary = null;
      const parts = Array.isArray(content)
        ? content
        : [{ type: 'text', text: content || '' }];
      for (const part of parts)
        if (part.type === 'tool_result')
          add({
            kind: 'result',
            id: part.tool_use_id,
            text: textOf(part.content, lost),
            failed: part.is_error === true,
          });
      const text = textOf(
        parts.filter((part) => part.type !== 'tool_result'),
        lost,
      );
      if (text) add({ kind: record.isMeta ? 'system' : 'user', text });
    } else {
      const model = record.message?.model;
      if (model && model !== '<synthetic>') session.model = model;
      const turn = record.message?.id;
      for (const part of Array.isArray(content) ? content : []) {
        if (part.type === 'text' && part.text)
          add({ kind: 'agent', turn, text: part.text });
        else if (part.type === 'thinking' && part.thinking)
          add({ kind: 'reasoning', turn, text: part.thinking });
        else if (/thinking/.test(part.type || ''))
          count(lost, 'encrypted reasoning items');
        else if (part.type === 'tool_use')
          add({
            kind: 'call',
            turn,
            id: part.id,
            name: part.name,
            args: parseArguments(part.input),
          });
        else if (part.type !== 'text') count(lost, 'other content parts');
      }
    }
  }
  return session;
}

// ---- Which format is it? --------------------------------------------------

async function detect(file) {
  let format = null;
  const input = fs.createReadStream(file, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.type === 'meta' && record.meta?.schema_version) format = 'atif';
    else if (record?.payload && record.type) format = 'codex';
    else if (record?.sessionId || record?.uuid) format = 'claude-code';
    if (format) break;
  }
  lines.close();
  // Let go of the file, or Windows keeps it locked against its owner.
  if (!input.closed) {
    input.destroy();
    await once(input, 'close');
  }
  if (!format)
    throw new Error(
      `${path.basename(file)} isn't a Codex, Claude Code or ATIF 2.0 session file`,
    );
  return format;
}

const readers = { codex: readCodex, 'claude-code': readClaude };

module.exports = { compactJson, detect, readers };
