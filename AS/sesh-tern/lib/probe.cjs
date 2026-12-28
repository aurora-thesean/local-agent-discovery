// Two small made-up requests that show how a server treats a session. Nothing
// of the user's is in them.
const { request } = require('../../model-hound/lib/http.cjs');

const WORDS = 'The blue folder comes first and the green one last. '.repeat(4);

const body = (model, words) => ({
  model,
  input: [
    { type: 'message', role: 'user', content: 'Look at the folder.' },
    ...(words
      ? [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: words }],
          },
        ]
      : []),
    {
      type: 'function_call',
      call_id: 'call_1',
      name: 'exec_command',
      arguments: '{"cmd":"ls"}',
    },
    { type: 'function_call_output', call_id: 'call_1', output: 'a.txt' },
    {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'There is one file.' }],
    },
    { type: 'message', role: 'user', content: 'Say ok.' },
  ],
  tools: [
    {
      type: 'function',
      name: 'exec_command',
      description: 'Runs a command.',
      parameters: {
        type: 'object',
        properties: { cmd: { type: 'string' } },
        required: ['cmd'],
      },
    },
  ],
  max_output_tokens: 16,
  stream: false,
});

// Do the words an agent says next to a tool call reach the model? If they do,
// the server counts more tokens with them than without.
async function probe({ url, model }) {
  const count = async (words) => {
    const { status, json } = await request(`${url}/v1/responses`, {
      body: body(model, words),
      timeout: 10 * 60 * 1000,
    });
    if (status === 404 || status === 405)
      throw new Error(
        `The server at ${url} has no /v1/responses, which Codex needs. A newer version of it may`,
      );
    if (!status)
      throw new Error(
        `The server at ${url} didn't answer a small test request`,
      );
    if (status >= 300)
      throw new Error(
        `The server at ${url} refused a small test request: ${json?.error?.message || json?.error || status}`,
      );
    return json?.usage?.input_tokens;
  };
  const without = await count('');
  const having = await count(WORDS);
  if (!without || !having) return { wordsReach: null };
  return { wordsReach: having - without > 20 };
}

module.exports = { probe };
