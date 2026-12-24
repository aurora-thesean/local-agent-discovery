// Do the agreed rules reach the model at all? llama-server can show the prompt
// it would make, so this asks for that and looks for each rule in it.
//
//   node heard.cjs http://127.0.0.1:8080
const { TASKS, makeTaskSession } = require('./tasks.cjs');

// The chat messages that llama-server makes of a Codex session: what the agent
// says and the command it runs next become one message.
function toMessages(session, last) {
  const messages = [];
  const agent = () => {
    if (messages.at(-1)?.role !== 'assistant')
      messages.push({ role: 'assistant' });
    return messages.at(-1);
  };
  for (const [n, turn] of session.windows.flat().entries()) {
    if (turn.role === 'user')
      messages.push({ role: 'user', content: turn.text });
    if (turn.role === 'agent') {
      const message = agent();
      message.content = `${message.content || ''}${turn.text}`;
    }
    if (turn.role !== 'tool') continue;
    const message = agent();
    message.tool_calls = [
      ...(message.tool_calls || []),
      {
        id: `call-${n}`,
        type: 'function',
        function: {
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: turn.command }),
        },
      },
    ];
    messages.push({
      role: 'tool',
      tool_call_id: `call-${n}`,
      content: turn.output,
    });
  }
  return [...messages, { role: 'user', content: last }];
}

async function main(server) {
  for (const task of TASKS) {
    const answer = await fetch(new URL('/apply-template', server), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: toMessages(makeTaskSession(task), task.next),
      }),
    });
    if (!answer.ok) throw new Error(`${server} answered ${answer.status}`);
    const { prompt } = await answer.json();
    const said = {
      stated: task.stated.say,
      settled: task.settled.say,
      changed: task.changed.then,
    };
    const heard = Object.entries(said).map(
      ([rule, text]) => `${rule} ${prompt.includes(text) ? 'yes' : 'NO'}`,
    );
    console.log(`${task.id}: ${heard.join(', ')}`);
  }
}

if (require.main === module)
  main(process.argv[2] || 'http://127.0.0.1:8080').catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });

module.exports = { toMessages };
