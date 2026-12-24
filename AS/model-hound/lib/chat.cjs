// Sends messages to a picked model and times the reply.
const http = require('node:http');
const https = require('node:https');
const { request } = require('./http.cjs');
const { rememberSpeed } = require('./speed.cjs');
const { useUp } = require('./trust.cjs');

// Some servers leave a model's thinking inside its reply.
function split(text) {
  const last = text.lastIndexOf('<|channel|>final');
  if (last >= 0) {
    const start = text.indexOf('<|message|>', last) + '<|message|>'.length;
    return { text: text.slice(start), reasoning: text.slice(0, last) };
  }
  if (text.includes('<|channel|>')) return { text: '', reasoning: text };
  const thinking = /<think>([\s\S]*?)(?:<\/think>|$)/.exec(text);
  return thinking
    ? { text: text.replace(thinking[0], ''), reasoning: thinking[1] }
    : { text, reasoning: '' };
}

function stream(address, body, onEvent) {
  const url = new URL(address);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    // No deadline: a small machine can take minutes over one reply.
    const call = client.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json' } },
      (response) => {
        response.setEncoding('utf8');
        let rest = '';
        let failure = '';
        const take = (line) => {
          const json = line.replace(/^data: ?/, '').trim();
          if (json.startsWith('{')) onEvent(JSON.parse(json));
        };
        response.on('error', reject);
        response.on('data', (part) => {
          if (response.statusCode >= 300) {
            failure = (failure + part).slice(0, 300);
            return;
          }
          const lines = (rest + part).split('\n');
          rest = lines.pop();
          try {
            lines.forEach(take);
          } catch (error) {
            call.destroy();
            reject(error);
          }
        });
        response.on('end', () => {
          if (response.statusCode >= 300)
            return reject(
              new Error(
                `${url.host} answered ${response.statusCode}: ${failure}`,
              ),
            );
          try {
            take(rest);
          } catch (error) {
            return reject(error);
          }
          resolve();
        });
      },
    );
    call.on('error', (error) =>
      reject(
        new Error(`Can't reach ${url.host}: ${error.code || error.message}`),
      ),
    );
    call.end(JSON.stringify(body));
  });
}

// Without a temperature the server's own setting counts. At 0, which looks like
// the careful choice, gpt-oss was seen to repeat one thought without end.
//
// target: { url, model, kind, context }. For Ollama and LM Studio the context
// is asked for as well: they set it when they load a model, and Ollama gives
// 4,096 tokens unless it's told otherwise.
function createChat(target, { maxTokens = 800, temperature } = {}) {
  const { url, model, kind, context } = target;
  let ready;
  return async (messages, overrides = {}) => {
    ready ??= prepare(target);
    const id = await ready;
    const limit = overrides.maxTokens ?? maxTokens;
    const started = performance.now();
    const now = () => (performance.now() - started) / 1000;
    let [text, reasoning, pieces, first, usage] = ['', '', 0, 0, null];
    const add = (words, thought) => {
      if (!words && !thought) return;
      first ||= now();
      pieces++;
      text += words || '';
      reasoning += thought || '';
    };
    if (kind === 'Ollama') {
      await stream(
        `${url}/api/chat`,
        {
          model: id,
          messages,
          stream: true,
          options: {
            temperature,
            num_predict: limit,
            ...(context && { num_ctx: context }),
          },
        },
        (event) => {
          if (event.error) throw new Error(event.error);
          add(event.message?.content, event.message?.thinking);
          if (event.done)
            usage = {
              prompt_tokens: event.prompt_eval_count,
              completion_tokens: event.eval_count,
            };
        },
      );
    } else {
      await stream(
        `${url}/v1/chat/completions`,
        {
          model: id,
          messages,
          temperature,
          max_tokens: limit,
          stream: true,
          stream_options: { include_usage: true },
        },
        (event) => {
          if (event.error)
            throw new Error(event.error.message || String(event.error));
          usage = event.usage || usage;
          const delta = event.choices?.[0]?.delta;
          add(delta?.content, delta?.reasoning_content || delta?.reasoning);
        },
      );
    }
    const total = now();
    const parts = split(text);
    const written = usage?.completion_tokens || pieces;
    const speed = {
      first,
      total,
      written: written > 8 ? (written - 1) / (total - first) : null,
      read: usage?.prompt_tokens > 200 ? usage.prompt_tokens / first : null,
    };
    rememberSpeed(url, model, speed);
    return {
      text: parts.text.trim(),
      reasoning: (reasoning + parts.reasoning).trim(),
      usage,
      speed,
    };
  };
}

// LM Studio loads a model with the context it's asked for here.
async function prepare({ url, model, key, kind, context, loaded, nearby }) {
  // Trust for one use ends here, before any text goes out.
  if (nearby) useUp(nearby, { id: nearby.network });
  if (kind !== 'LM Studio' || loaded !== false || !key) return model;
  const { status, json } = await request(`${url}/api/v1/models/load`, {
    body: { model: key, ...(context && { context_length: context }) },
    timeout: 10 * 60 * 1000,
  });
  if (status >= 300 || !json?.instance_id)
    throw new Error(`LM Studio couldn't load ${key}`);
  return json.instance_id;
}

module.exports = { createChat, ready: prepare, split };
