// Asks one address which model server it is and what its models are.
//
// Every model gets the same fields. null means the server doesn't say:
//   id, name   what to send as "model", and the name to show
//   type       chat | embedding | other | null
//   loaded     in memory now
//   context    tokens it takes in as it's set up now
//   contextMax tokens it could take in
//   tools      can call tools
//   billions   parameters, in billions
//   quant, bytes
//   cloud      the server passes requests on to another company or machine
const { request } = require('./http.cjs');

const EMBEDDING = /embed|(^|[-_/])(bge|gte|e5|minilm)[-_]/i;
const NOT_CHAT = /rerank|whisper|(^|[-_/])tts|stable-diffusion|flux/i;

const number = (value) =>
  Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;

// "8B", "26B-A4B", "360M" or a name that holds one, such as "qwen3-8b".
function billionsFrom(text) {
  const match = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s?([bm])(?![a-z0-9])/i.exec(
    text || '',
  );
  if (!match) return null;
  return match[2].toLowerCase() === 'm'
    ? Number(match[1]) / 1000
    : Number(match[1]);
}

const typeFromName = (name) => {
  if (EMBEDDING.test(name)) return 'embedding';
  return NOT_CHAT.test(name) ? 'other' : null;
};

const model = (fields) => ({
  name: fields.id,
  type: null,
  loaded: null,
  context: null,
  contextMax: null,
  tools: null,
  billions: billionsFrom(fields.id),
  quant: null,
  bytes: null,
  cloud: false,
  ...fields,
});

// LM Studio 0.4 and later: GET /api/v1/models. Its documentation doesn't say
// whether a model that was loaded by hand in the app is listed there as an
// instance. The older list has a state for every model, so where the new one
// shows nothing loaded, the older one has the last word.
function fromLmStudio(list, older = []) {
  return list.map((entry) => {
    const other = older.find(
      (one) => one.id === entry.key && one.state === 'loaded',
    );
    const instances = entry.loaded_instances?.length
      ? entry.loaded_instances
      : other
        ? [{ config: { context_length: other.loaded_context_length } }]
        : [];
    const [instance] = [...instances].sort(
      (a, b) =>
        (b.config?.context_length || 0) - (a.config?.context_length || 0),
    );
    const types = { llm: 'chat', embedding: 'embedding' };
    return model({
      id: instance?.id || entry.key,
      key: entry.key,
      name: entry.display_name || entry.key,
      type: types[entry.type] || 'other',
      loaded: Boolean(instance),
      context: number(instance?.config?.context_length),
      contextMax: number(entry.max_context_length),
      tools: entry.capabilities?.trained_for_tool_use ?? null,
      billions: billionsFrom(entry.params_string) ?? billionsFrom(entry.key),
      quant: entry.quantization?.name ?? null,
      bytes: number(entry.size_bytes),
    });
  });
}

// Earlier LM Studio: GET /api/v0/models.
function fromOldLmStudio(list) {
  const types = { llm: 'chat', vlm: 'chat', embeddings: 'embedding' };
  return list.map((entry) =>
    model({
      id: entry.id,
      type: types[entry.type] || 'other',
      loaded: entry.state === 'loaded',
      context: number(entry.loaded_context_length),
      contextMax: number(entry.max_context_length),
      tools: Array.isArray(entry.capabilities)
        ? entry.capabilities.includes('tool_use')
        : null,
      quant: entry.quantization ?? null,
    }),
  );
}

async function fromOllama(base, tags, options) {
  const running = (await request(`${base}/api/ps`, options)).json?.models || [];
  return Promise.all(
    tags.map(async (entry) => {
      const id = entry.model || entry.name;
      const { json: more = {} } = await request(`${base}/api/show`, {
        ...options,
        body: { model: id },
      });
      const can = Array.isArray(more?.capabilities) ? more.capabilities : null;
      const live = running.find((one) => (one.model || one.name) === id);
      const longest = Object.entries(more?.model_info || {}).find(([name]) =>
        name.endsWith('.context_length'),
      );
      const set = /^num_ctx\s+(\d+)/m.exec(more?.parameters || '');
      const cloud = Boolean(
        entry.remote_host || entry.remote_model || more?.remote_host,
      );
      let type = typeFromName(id);
      if (can) {
        type = 'other';
        if (can.includes('embedding')) type = 'embedding';
        if (can.includes('completion')) type = 'chat';
      }
      return model({
        id,
        type,
        loaded: Boolean(live),
        context: number(live?.context_length) ?? number(set?.[1]),
        contextMax: number(longest?.[1]),
        tools: can ? can.includes('tools') : null,
        billions:
          billionsFrom(entry.details?.parameter_size) ?? billionsFrom(id),
        quant: entry.details?.quantization_level || null,
        bytes: cloud ? null : number(entry.size),
        cloud,
      });
    }),
  );
}

function fromLlamaCpp(list, props) {
  return list.map((entry) =>
    model({
      id: entry.id,
      type: typeFromName(entry.id) || 'chat',
      // A router lists models that it hasn't started yet.
      loaded: entry.status ? entry.status.value === 'loaded' : true,
      context: number(entry.meta?.n_ctx),
      contextMax: number(entry.meta?.n_ctx_train),
      tools: props?.chat_template_caps?.supports_tools ?? null,
      billions:
        (number(entry.meta?.n_params) || 0) / 1e9 || billionsFrom(entry.id),
      quant: entry.meta?.ftype || null,
      bytes: number(entry.meta?.size),
    }),
  );
}

// vLLM loads its models at the start. It doesn't say whether it was started
// with tool calling, which is off by default.
const fromVllm = (list) =>
  list.map((entry) =>
    model({
      id: entry.id,
      type: typeFromName(entry.id),
      loaded: true,
      context: number(entry.max_model_len),
      contextMax: number(entry.max_model_len),
    }),
  );

const plain = (list) =>
  list.map((entry) => model({ id: entry.id, type: typeFromName(entry.id) }));

// Resolves to null when nothing there answers like a model server. With
// tellLate, a server that didn't answer in time comes back as { late: true }.
async function identify(base, { timeout, tellLate } = {}) {
  const options = { timeout };
  const get = async (path) => (await request(`${base}${path}`, options)).json;
  const first = await request(`${base}/v1/models`, options);
  if (first.late && tellLate) return { url: base, late: true, models: [] };
  if (first.status === 401 || first.status === 403)
    return { url: base, kind: null, version: null, locked: true, models: [] };
  const list = first.json?.data;
  // Ollama has sent null in place of an empty list.
  if (first.json?.object !== 'list' || !(Array.isArray(list) || list === null))
    return null;
  const entries = (list || []).filter((entry) => typeof entry?.id === 'string');
  const found = (kind, models, version = null) => ({
    url: base,
    kind,
    version,
    locked: false,
    models,
  });
  const owner = entries[0]?.owned_by;
  if (owner === 'llamacpp') {
    const props = await get('/props');
    return found(
      'llama.cpp',
      fromLlamaCpp(entries, props),
      props?.build_info || null,
    );
  }
  if (owner === 'vllm')
    return found('vLLM', fromVllm(entries), (await get('/version'))?.version);
  const [studio, tags] = await Promise.all([
    get('/api/v1/models'),
    get('/api/tags'),
  ]);
  if (Array.isArray(studio?.models) && studio.models.every((one) => one.key)) {
    const cold = !studio.models.some((one) => one.loaded_instances?.length);
    const older = cold ? (await get('/api/v0/models'))?.data : [];
    return found(
      'LM Studio',
      fromLmStudio(studio.models, Array.isArray(older) ? older : []),
    );
  }
  if (Array.isArray(tags?.models))
    return found(
      'Ollama',
      await fromOllama(base, tags.models, options),
      (await get('/api/version'))?.version,
    );
  const old = await get('/api/v0/models');
  if (Array.isArray(old?.data) && old.data.every((one) => one.state))
    return found('LM Studio', fromOldLmStudio(old.data));
  return found('unknown', plain(entries));
}

const unlisted = (id) => model({ id });

module.exports = { billionsFrom, identify, unlisted };
