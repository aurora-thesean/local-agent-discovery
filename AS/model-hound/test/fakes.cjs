// Stand-in servers that answer like the real ones, from their documentation
// (LM Studio, Ollama), their source (vLLM) or a recorded reply (llama.cpp).
const http = require('node:http');

function serve(routes, host = '127.0.0.1', at = 0) {
  const asked = [];
  const server = http.createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const text = Buffer.concat(parts).toString();
      const body = text ? JSON.parse(text) : undefined;
      asked.push({ path: request.url, body });
      let answer = routes[request.url];
      if (typeof answer === 'function') answer = answer(body, response);
      if (response.writableEnded) return;
      if (answer === undefined) {
        response.writeHead(404, { 'content-type': 'application/json' });
        return response.end('{"error":"not found"}');
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer));
    });
  });
  return new Promise((resolve) =>
    server.listen(at, host, () => {
      const { port } = server.address();
      resolve({
        asked,
        port,
        url: `http://${host}:${port}`,
        stop: () => {
          server.closeAllConnections();
          return new Promise((done) => server.close(done));
        },
      });
    }),
  );
}

const list = (entries) => ({ object: 'list', data: entries });

const studioModel = (key, more = {}) => ({
  type: 'llm',
  publisher: 'made-up',
  key,
  display_name: key.toUpperCase(),
  architecture: 'made-up',
  quantization: { name: 'Q4_K_M', bits_per_weight: 4 },
  size_bytes: 5e9,
  params_string: '8B',
  loaded_instances: [],
  max_context_length: 131072,
  format: 'gguf',
  capabilities: { vision: false, trained_for_tool_use: true },
  ...more,
});

const studio = (models, more = {}) => ({
  '/v1/models': list(
    models.map(({ key }) => ({
      id: key,
      object: 'model',
      owned_by: 'organization_owner',
    })),
  ),
  '/api/v1/models': { models },
  ...more,
});

const oldStudio = (models) => ({
  '/v1/models': list(models.map(({ id }) => ({ id, object: 'model' }))),
  '/api/v0/models': list(models),
});

const ollama = (models, running = [], more = {}) => ({
  '/v1/models': list(
    models.map(({ name }) => ({
      id: name,
      object: 'model',
      owned_by: 'library',
    })),
  ),
  '/api/version': { version: '0.0.0-fake' },
  '/api/tags': {
    models: models.map(({ show, ...entry }) => ({
      model: entry.name,
      ...entry,
    })),
  },
  '/api/ps': { models: running },
  '/api/show': (body) => models.find((one) => one.name === body.model)?.show,
  ...more,
});

const vllm = (entries) => ({
  '/v1/models': list(
    entries.map((entry) => ({
      object: 'model',
      owned_by: 'vllm',
      root: entry.id,
      parent: null,
      ...entry,
    })),
  ),
  '/version': { version: '0.0.0-fake' },
});

const llamaCpp = (id, meta, caps) => ({
  '/v1/models': {
    models: [{ name: id, model: id }],
    ...list([{ id, object: 'model', owned_by: 'llamacpp', meta }]),
  },
  '/props': { build_info: 'b0-fake', chat_template_caps: caps },
});

module.exports = {
  list,
  llamaCpp,
  oldStudio,
  ollama,
  serve,
  studio,
  studioModel,
  vllm,
};
