// Sends messages to a picked model and times the reply.
const http = require('node:http');
const https = require('node:https');
const { request } = require('./http.cjs');
const { rememberLoad, rememberSpeed } = require('./speed.cjs');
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

// patience: how many seconds the first piece of an answer may take.
function stream(address, body, onEvent, patience) {
  const url = new URL(address);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    // No deadline by itself: a small machine can take minutes over one reply.
    let timer;
    const call = client.request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json' } },
      (response) => {
        response.setEncoding('utf8');
        let rest = '';
        let failure = '';
        const take = (line) => {
          const json = line.replace(/^data: ?/, '').trim();
          if (!json.startsWith('{')) return;
          clearTimeout(timer);
          onEvent(JSON.parse(json));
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
    if (patience)
      timer = setTimeout(() => {
        reject(new Error(`${url.host} gave no answer in ${patience} seconds`));
        call.destroy();
      }, patience * 1000);
    call.on('close', () => clearTimeout(timer));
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
function createChat(
  target,
  { maxTokens = 800, temperature, patience, onLoad } = {},
) {
  const { url, model, kind, context } = target;
  let loading;
  return async (messages, overrides = {}) => {
    loading ??= ready(target, { onLoad });
    const id = await loading;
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
        patience,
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
        patience,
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
    rememberSpeed(url, target.key || model, speed);
    return {
      text: parts.text.trim(),
      reasoning: (reasoning + parts.reasoning).trim(),
      usage,
      speed,
    };
  };
}

const MINUTES = 5;

// Loads the model if it isn't loaded, with a limit, and remembers how that
// went. Only a model that was named, or picked with loading allowed, gets here
// without being loaded.
async function ready(target, { minutes = MINUTES, onLoad = () => {} } = {}) {
  const { url, model, key, loaded, nearby } = target;
  // Trust for one use ends here, before any text goes out.
  if (nearby) useUp(nearby, { id: nearby.network });
  if (loaded === true) return model;
  onLoad({ model, url, minutes });
  try {
    const id = await load(target, minutes * 60 * 1000);
    rememberLoad(url, key || model);
    return id;
  } catch (error) {
    // A server that can't be reached says nothing about its models.
    if (error.unreachable) throw error;
    rememberLoad(url, key || model, error.message);
    throw new Error(
      `${model} didn't load at ${url}: ${error.message}. It won't be picked there again unless it's named`,
      { cause: error },
    );
  }
}

async function load({ url, model, key, kind, context }, timeout) {
  const ask = async (path, body) => {
    const started = performance.now();
    const { status, json } = await request(`${url}${path}`, { body, timeout });
    if (status && status < 300) return json;
    const given = json?.error?.message || json?.error || json?.message;
    if (status) throw new Error(given || `the server answered ${status}`);
    if (performance.now() - started >= timeout - 50)
      throw new Error(`not done after ${timeout / 60000} minutes`);
    throw Object.assign(new Error(`The server at ${url} can't be reached`), {
      unreachable: true,
    });
  };
  // LM Studio and Ollama can be told how much room to load it with.
  if (kind === 'LM Studio' && key) {
    const json = await ask('/api/v1/models/load', {
      model: key,
      ...(context && { context_length: context }),
    });
    if (!json?.instance_id) throw new Error('the server gave no instance');
    return json.instance_id;
  }
  if (kind === 'Ollama') {
    await ask('/api/generate', {
      model,
      ...(context && { options: { num_ctx: context } }),
    });
    return model;
  }
  // Others load a model when they're first asked something.
  await ask('/v1/chat/completions', {
    model,
    messages: [{ role: 'user', content: 'Say ok.' }],
    max_tokens: 1,
  });
  return model;
}

module.exports = { createChat, ready, split };
