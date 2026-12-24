// Writes a made-up session down the way Codex does.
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

module.exports = { toCodex, transcript };
