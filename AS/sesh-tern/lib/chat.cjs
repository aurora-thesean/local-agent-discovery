// Talks to a chat-completions server such as LM Studio, Ollama or llama.cpp.
const http = require('node:http');
const https = require('node:https');

function post(url, body) {
  const client = url.protocol === 'https:' ? https : http;
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    // No timeout: a small machine can take minutes over one reply.
    const request = client.request(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(data),
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (response.statusCode >= 300)
            reject(
              new Error(
                `${url.host} answered ${response.statusCode}: ${text.slice(0, 300)}`,
              ),
            );
          else resolve(text);
        });
      },
    );
    request.on('error', (error) =>
      reject(
        new Error(`Can't reach ${url.host}: ${error.code || error.message}`),
      ),
    );
    request.end(data);
  });
}

function createChat({ endpoint, model, maxTokens = 800, temperature = 0 }) {
  const url = new URL(`${endpoint.replace(/\/+$/, '')}/chat/completions`);
  return async (messages, overrides = {}) => {
    const raw = await post(url, {
      model,
      messages,
      max_tokens: maxTokens,
      temperature,
      ...overrides,
    });
    const answer = JSON.parse(raw);
    const message = answer.choices?.[0]?.message;
    if (!message) throw new Error(`${url.host} sent a reply with no message`);
    const content = message.content || '';
    // Some servers leave a model's thinking inside the reply.
    const thinking = content.match(/<think>([\s\S]*?)<\/think>/);
    return {
      text: content.replace(/<think>[\s\S]*?<\/think>/, '').trim(),
      reasoning: (message.reasoning_content || thinking?.[1] || '').trim(),
      usage: answer.usage,
    };
  };
}

module.exports = { createChat };
