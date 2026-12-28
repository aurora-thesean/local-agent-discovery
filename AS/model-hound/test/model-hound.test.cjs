const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'model-hound-'));
process.env.MODEL_HOUND_HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));

const fake = require('./fakes.cjs');
const {
  choose,
  createChat,
  findLocal,
  findNamed,
} = require('../lib/index.cjs');
const { billionsFrom, identify } = require('../lib/identify.cjs');
const { pick } = require('../lib/pick.cjs');
const { addressesOn, isPrivate, tidyMac } = require('../lib/network.cjs');
const { untilFrom } = require('../lib/nearby.cjs');
const { isTrusted, trust } = require('../lib/trust.cjs');
const { fromLsof, fromNetstat, fromProc } = require('../lib/ports.cjs');
const { rememberSpeed } = require('../lib/speed.cjs');
const system = require('../lib/run.cjs');
const { ready, split } = require('../lib/chat.cjs');

const HOUND = path.join(__dirname, '../bin/model-hound.cjs');

async function using(routes, use) {
  const servers = [];
  for (const one of [routes].flat()) servers.push(await fake.serve(one));
  try {
    return await use(...servers);
  } finally {
    await Promise.all(servers.map((server) => server.stop()));
  }
}

test('LM Studio: loaded size, tools, and which models only embed', () =>
  using(
    fake.studio([
      fake.studioModel('made-up/big', {
        params_string: '26B-A4B',
        loaded_instances: [{ id: 'big:2', config: { context_length: 4096 } }],
      }),
      fake.studioModel('made-up/embed', {
        type: 'embedding',
        params_string: null,
        capabilities: undefined,
        max_context_length: 2048,
      }),
    ]),
    async ({ url }) => {
      const { kind, models } = await identify(url);
      assert.equal(kind, 'LM Studio');
      const [big, embed] = models;
      assert.deepEqual(
        [big.id, big.type, big.loaded, big.context, big.contextMax],
        ['big:2', 'chat', true, 4096, 131072],
      );
      assert.deepEqual(
        [big.tools, big.billions, big.quant],
        [true, 26, 'Q4_K_M'],
      );
      assert.equal(embed.type, 'embedding');
      assert.equal(embed.tools, null);
    },
  ));

test('LM Studio before 0.4: what the older API gives, unknown for the rest', () =>
  using(
    fake.oldStudio([
      {
        id: 'qwen2-vl-7b',
        type: 'vlm',
        quantization: '4bit',
        state: 'not-loaded',
        max_context_length: 32768,
      },
    ]),
    async ({ url }) => {
      const { kind, models } = await identify(url);
      assert.equal(kind, 'LM Studio');
      assert.deepEqual(
        [
          models[0].type,
          models[0].loaded,
          models[0].contextMax,
          models[0].tools,
        ],
        ['chat', false, 32768, null],
      );
    },
  ));

test('Ollama: running size, capabilities, and models that run in a cloud', () =>
  using(
    fake.ollama(
      [
        {
          name: 'made:8b',
          size: 5e9,
          details: { parameter_size: '8.2B', quantization_level: 'Q4_K_M' },
          show: {
            capabilities: ['completion', 'tools'],
            model_info: { 'made.context_length': 40960 },
          },
        },
        {
          name: 'made:671b-cloud',
          size: 300,
          remote_host: 'https://example.com',
          details: {},
          show: { capabilities: ['completion', 'tools'], model_info: {} },
        },
        {
          name: 'nomic',
          size: 3e8,
          details: {},
          show: { capabilities: ['embedding'], model_info: {} },
        },
      ],
      [{ model: 'made:8b', context_length: 4096 }],
    ),
    async ({ url }) => {
      const { kind, version, models } = await identify(url);
      assert.deepEqual([kind, version], ['Ollama', '0.0.0-fake']);
      const [local, cloud, embed] = models;
      assert.deepEqual(
        [local.loaded, local.context, local.contextMax, local.tools],
        [true, 4096, 40960, true],
      );
      assert.equal(local.billions, 8.2);
      assert.equal(cloud.cloud, true);
      assert.equal(embed.type, 'embedding');
      const choice = await choose({
        endpoint: url,
        tools: true,
        context: 20000,
      });
      assert.equal(choice.best.id, 'made:8b');
      assert.match(
        choice.refused.find(({ model }) => model.cloud).why,
        /another company/,
      );
      const named = await choose({ endpoint: url, model: 'made:671b-cloud' });
      assert.match(named.why, /sends the text on/);
      // Asking for more than it has would make Ollama load it again.
      assert.equal(choice.target.context, 4096);
    },
  ));

test('vLLM and llama.cpp: their own fields', () =>
  using(
    [
      fake.vllm([{ id: 'made-up/Coder-30B', max_model_len: 65536 }]),
      fake.llamaCpp(
        'local.gguf',
        {
          n_ctx: 16384,
          n_ctx_train: 262144,
          n_params: 4022468096,
          size: 2491323904,
        },
        { supports_tools: true },
      ),
    ],
    async (one, two) => {
      const { servers } = await findLocal({ ports: [one.port, two.port] });
      const [vllm, llama] = servers;
      assert.equal(vllm.kind, 'vLLM');
      const [coder] = vllm.models;
      assert.deepEqual(
        [coder.context, coder.billions, coder.tools, coder.loaded],
        [65536, 30, null, true],
      );
      assert.equal(llama.kind, 'llama.cpp');
      const [local] = llama.models;
      assert.deepEqual([local.context, local.tools], [16384, true]);
      assert.ok(Math.abs(local.billions - 4.02) < 0.01);
    },
  ));

test('a server it does not know still counts, and other programs do not', () =>
  using(
    [
      { '/v1/models': fake.list([{ id: 'mystery-7b' }, { id: 'bge-m3' }]) },
      { '/v1/models': { hello: 'world' } },
      {},
    ],
    async (...all) => {
      const { servers } = await findLocal({
        ports: all.map((one) => one.port),
      });
      assert.equal(servers.length, 1);
      assert.equal(servers[0].kind, 'unknown');
      assert.deepEqual(
        servers[0].models.map((model) => model.type),
        [null, 'embedding'],
      );
    },
  ));

test('a server on an unusual port is found by itself', () =>
  using(fake.vllm([{ id: 'odd-8b', max_model_len: 8192 }]), async ({ url }) => {
    const { servers } = await findLocal();
    assert.ok(servers.some((server) => server.url === url));
  }));

test('listening ports are read from each system', () => {
  assert.deepEqual(
    fromProc(
      '  sl  local_address rem_address   st\n' +
        '   0: 0100007F:04D2 00000000:0000 0A 00000000:00000000\n' +
        '   1: 0100007F:9C40 0100007F:04D2 01 00000000:00000000\n',
    ),
    [1234],
  );
  assert.deepEqual(
    fromLsof('p12\nf3\nn127.0.0.1:1234\nn*:8080\n'),
    [1234, 8080],
  );
  assert.deepEqual(
    fromNetstat(
      '  TCP    127.0.0.1:1234         0.0.0.0:0              ABHÖREN         4711\r\n' +
        '  TCP    192.168.1.2:50000      93.184.216.34:443      HERGESTELLT     4711\r\n' +
        '  TCP    [::]:11434             [::]:0                 ABHÖREN         4712\r\n',
    ),
    [1234, 11434],
  );
});

test('sizes are read from names', () => {
  assert.equal(billionsFrom('26B-A4B'), 26);
  assert.equal(billionsFrom('qwen3-1.7b-q4'), 1.7);
  assert.equal(billionsFrom('360M'), 0.36);
  assert.equal(billionsFrom('gemma3n:e4b'), null);
  assert.equal(billionsFrom('phi-4'), null);
});

const model = (id, more) => ({
  id,
  type: 'chat',
  loaded: false,
  context: null,
  contextMax: 32768,
  tools: true,
  billions: 8,
  bytes: null,
  cloud: false,
  speed: null,
  ...more,
});
const from = (models, local = true) => [
  { url: 'http://x', kind: 'x', local, models },
];
const best = (models, need) => pick(from(models), need).best?.id;
const loaded = { loaded: true, context: 8192 };

test('a loaded model that can do the job comes before any other', () => {
  const huge = model('cold-120', { billions: 120, speed: { written: 90 } });
  assert.equal(
    best([huge, model('warm-4', { ...loaded, billions: 4 })]),
    'warm-4',
  );
  // On another server too, and also when loading is allowed.
  const servers = [
    ...from([huge]),
    { ...from([model('warm', loaded)], false)[0], url: 'http://y' },
  ];
  for (const load of [false, true])
    assert.equal(pick(servers, { load }).best.id, 'warm');
  // It has to be able to do the job.
  const small = { ...loaded, context: 4096 };
  for (const [warm, need] of [
    [{ ...loaded, tools: false }, { tools: true }],
    [small, { context: 20000, least: 6000 }],
  ]) {
    const { best: none, cold } = pick(from([huge, model('warm', warm)]), need);
    assert.equal(none, null);
    assert.equal(cold[0].model.id, 'cold-120');
  }
});

test('nothing is loaded without being asked for', () => {
  const models = [model('a'), model('b', { loaded: null })];
  const { best: none, cold } = pick(from(models));
  assert.equal(none, null);
  assert.deepEqual(
    cold.map((one) => one.model.id),
    ['a', 'b'],
  );
  assert.equal(best(models, { load: true }), 'a');
  assert.equal(best([model('b')], { named: true }), 'b');
});

test('among loaded models, the pick follows the job', () => {
  const warm = (id, more) => model(id, { ...loaded, ...more });
  assert.equal(
    best([warm('eight'), warm('thirty', { billions: 30 })]),
    'thirty',
  );
  assert.equal(
    best([warm('short'), warm('long', { context: 32768 })], { context: 20000 }),
    'long',
  );
  assert.equal(
    best(
      [
        warm('no', { tools: false, billions: 30 }),
        warm('maybe', { tools: null }),
        warm('yes'),
      ],
      { tools: true },
    ),
    'yes',
  );
  assert.equal(
    best([warm('tiny', { billions: 1.7 }), warm('usable')]),
    'usable',
  );
  assert.equal(
    best([
      warm('crawls', { billions: 30, speed: { written: 0.8 } }),
      warm('runs', { speed: { written: 20 } }),
    ]),
    'runs',
    'measured speed counts',
  );
  assert.equal(best([warm('embed', { type: 'embedding' })]), undefined);
});

test('what to load: what worked there, never what failed there', () => {
  const load = { load: true };
  const at = '2026-01-05T09:00:00.000Z';
  const failed = model('failed', {
    billions: 120,
    history: { failed: { at, why: 'out of memory' } },
  });
  const worked = model('worked', { history: { worked: at } });
  const untried = model('untried', { billions: 70 });
  assert.equal(best([failed, untried, worked], load), 'worked');
  const { refused } = pick(from([failed]), load);
  assert.match(
    refused[0].why,
    /didn't load there on 2026-01-05: out of memory/,
  );
  assert.equal(best([failed], { named: true }), 'failed');
  // Loaded by hand since then, so it does fit.
  assert.equal(best([{ ...failed, ...loaded }]), 'failed');
  // Too big for this machine's memory. Another machine's isn't known, so there
  // the smaller one goes first.
  assert.equal(
    best([model('huge', { billions: 400, bytes: 1e15 }), model('fits')], load),
    'fits',
  );
  const away = pick(
    from([untried, model('nine', { billions: 9 })], false),
    load,
  );
  assert.equal(away.best.id, 'nine');
  assert.match(away.why, /memory isn't known/);
});

test('LM Studio: a model that only the older list calls loaded counts', () =>
  using(
    fake.studio([fake.studioModel('made-up/one'), fake.studioModel('two')], {
      '/api/v0/models': fake.list([
        { id: 'made-up/one', state: 'loaded', loaded_context_length: 9000 },
        { id: 'two', state: 'not-loaded' },
      ]),
    }),
    async ({ url }) => {
      const { best: one } = await choose({ endpoint: url });
      assert.deepEqual(
        [one.id, one.loaded, one.context],
        ['made-up/one', true, 9000],
      );
    },
  ));

test('naming a model or a server wins', () =>
  using(
    fake.studio([
      fake.studioModel('made-up/one'),
      fake.studioModel('made-up/two', { params_string: '70B', size_bytes: 1 }),
    ]),
    async ({ url }) => {
      assert.equal(
        (await choose({ endpoint: url, load: true })).best.id,
        'made-up/two',
      );
      assert.equal(
        (await choose({ endpoint: `${url}/v1/`, model: 'made-up/one' })).best
          .id,
        'made-up/one',
      );
      const { target } = await choose({ endpoint: url, model: 'not-listed' });
      assert.deepEqual([target.url, target.model], [url, 'not-listed']);
    },
  ));

const events = (response, list, prefix = 'data: ') => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of list)
    response.write(`${prefix}${JSON.stringify(event)}\n`);
  response.end(prefix ? 'data: [DONE]\n' : '');
};

test('LM Studio is asked to load the model with the size the job needs', () =>
  using(
    fake.studio([fake.studioModel('made-up/one')], {
      '/api/v1/models/load': () => ({ status: 'loaded', instance_id: 'one:1' }),
      '/v1/chat/completions': (_, response) =>
        events(response, [
          { choices: [{ delta: { reasoning_content: 'hm' } }] },
          { choices: [{ delta: { content: 'Hel' } }] },
          { choices: [{ delta: { content: 'lo' } }] },
        ]),
    }),
    async ({ url, asked }) => {
      const { target } = await choose({
        endpoint: url,
        context: 12000,
        load: true,
      });
      const reply = await createChat(target)([{ role: 'user', content: 'Hi' }]);
      assert.deepEqual([reply.text, reply.reasoning], ['Hello', 'hm']);
      const load = asked.find(({ path: name }) => name.endsWith('/load'));
      assert.deepEqual(load.body, {
        model: 'made-up/one',
        context_length: 12000,
      });
      assert.equal(asked.at(-1).body.model, 'one:1');
      // The server's own temperature counts unless the caller names one.
      assert.equal('temperature' in asked.at(-1).body, false);
    },
  ));

test('Ollama is sent the size too, because it gives 4,096 tokens by itself', () =>
  using(
    fake.ollama(
      [
        {
          name: 'made:8b',
          size: 1,
          details: {},
          show: {
            capabilities: ['completion'],
            model_info: { 'made.context_length': 40960 },
          },
        },
      ],
      [],
      {
        '/api/generate': { done: true },
        '/api/chat': (_, response) =>
          events(
            response,
            [
              { message: { content: 'Hello' } },
              { done: true, prompt_eval_count: 5, eval_count: 2 },
            ],
            '',
          ),
      },
    ),
    async ({ url, asked }) => {
      const { target } = await choose({
        endpoint: url,
        context: 12000,
        load: true,
      });
      const reply = await createChat(target)([{ role: 'user', content: 'Hi' }]);
      assert.equal(reply.text, 'Hello');
      assert.equal(asked.at(-1).body.options.num_ctx, 12000);
    },
  ));

test('thinking is kept apart from the reply', () => {
  assert.deepEqual(split('<think>a</think>b'), { text: 'b', reasoning: 'a' });
  assert.equal(
    split(
      '<|channel|>analysis<|message|>a<|end|><|start|>assistant<|channel|>final<|message|>b',
    ).text,
    'b',
  );
  assert.equal(split('<|channel|>analysis<|message|>cut').text, '');
});

test('speed is remembered without any text', async () => {
  rememberSpeed('http://x', 'm', { read: 100.04, written: 12.34 });
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'speed.json')));
  const { at, ...rest } = saved['http://x m'];
  assert.deepEqual(rest, { read: 100, written: 12.3 });
});

test('hardware addresses are read in each spelling', () => {
  assert.equal(tidyMac('AA-BB-CC-DD-EE-0F'), 'aa:bb:cc:dd:ee:0f');
  assert.equal(tidyMac('a:b:c:d:e:f'), '0a:0b:0c:0d:0e:0f');
  assert.equal(tidyMac('00:00:00:00:00:00'), null);
  assert.equal(tidyMac('(incomplete)'), null);
});

test('a search covers the addresses nearby and never this one', () => {
  const all = addressesOn({ address: '10.1.2.3', range: '10.0.0.0/8' });
  assert.equal(all.length, 253);
  assert.ok(all.includes('10.1.2.254') && !all.includes('10.1.2.3'));
  assert.equal(isPrivate('172.32.0.1'), false);
});

test('trust runs out, and holds for one network, machine and port', () => {
  const network = { id: 'home', range: '192.168.1.0/24' };
  const server = { host: '192.168.1.5', port: 1234, mac: 'aa', kind: 'x' };
  trust(server, network, { until: new Date(Date.now() + 60000) });
  assert.ok(isTrusted(server, network));
  assert.ok(isTrusted({ ...server, host: '192.168.1.9' }, network));
  assert.ok(!isTrusted({ ...server, mac: 'bb' }, network));
  assert.ok(!isTrusted({ ...server, port: 8000 }, network));
  assert.ok(!isTrusted(server, { ...network, id: 'cafe' }));
  trust(server, network, { until: new Date(Date.now() - 1) });
  assert.ok(!isTrusted(server, network));
  assert.throws(() => untilFrom('soon'), /30m, 8h or 7d/);
});

const run = (args) =>
  new Promise((resolve) =>
    execFile(process.execPath, [HOUND, ...args], (error, stdout, stderr) =>
      resolve({ code: error?.code || 0, stdout, stderr }),
    ),
  );

const warmModel = (more) =>
  fake.studioModel('made-up/one', {
    loaded_instances: [{ id: 'one:1', config: { context_length: 16384 } }],
    ...more,
  });

test('the command answers in words and in JSON', () =>
  using(fake.studio([warmModel()]), async ({ url }) => {
    const words = await run(['--endpoint', url]);
    assert.match(words.stdout, /LM Studio at/);
    assert.match(words.stdout, /Picked one:1 on LM Studio/);
    const json = JSON.parse(
      (await run(['pick', '--json', '--endpoint', url])).stdout,
    );
    assert.equal(json.picked.target.url, url);
    const none = await run(['pick', '--endpoint', url, '--context', '1e9']);
    assert.equal(none.code, 0, 'the largest there is, when none is enough');
    const gone = await run(['pick', '--endpoint', 'http://127.0.0.1:9']);
    assert.equal(gone.code, 1);
    assert.match(gone.stderr, /No model server answered/);
  }));

test('the command names a model to load, and loads it only when told', () =>
  using(
    fake.studio(
      [
        fake.studioModel('made-up/nine', { params_string: '9B' }),
        fake.studioModel('made-up/huge', { params_string: '120B' }),
      ],
      {
        '/api/v1/models/load': (body, response) => {
          if (body.model === 'made-up/nine')
            return { status: 'loaded', instance_id: 'nine:1' };
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end('{"error":{"message":"insufficient memory"}}');
          return undefined;
        },
      },
    ),
    async ({ url, asked }) => {
      const loads = () => asked.filter(({ path: at }) => at.endsWith('/load'));
      for (const command of ['list', 'pick', 'time']) {
        const { code, stderr } = await run([command, '--endpoint', url]);
        assert.equal(code, 1, command);
        assert.match(stderr, /nothing is loaded without your say/);
        assert.match(
          stderr,
          /model-hound (load|time) --model "made-up\/(nine|huge)"/,
        );
      }
      assert.equal(loads().length, 0);
      const json = JSON.parse(
        (await run(['pick', '--json', '--endpoint', url])).stdout,
      );
      assert.equal(json.picked, null);
      assert.equal(json.not_loaded.length, 2);

      const failed = await run([
        'load',
        '--model',
        'made-up/huge',
        '--wait',
        '0.01',
        '--endpoint',
        url,
      ]);
      assert.equal(failed.code, 1);
      assert.match(failed.stderr, /Loading made-up\/huge at /);
      assert.match(failed.stderr, /didn't load at .*insufficient memory/);
      // From now on the one that failed isn't offered.
      const now = await run(['load', '--endpoint', url]);
      assert.equal(now.code, 0, now.stderr);
      assert.match(now.stdout, /nine:1 is loaded/);
      assert.deepEqual(
        loads().map(({ body }) => body.model),
        ['made-up/huge', 'made-up/nine'],
      );
    },
  ));

test('a slow answer from the system is kept for a while, a quick one is not', async () => {
  const ask = (more) =>
    system.run(process.execPath, ['-p', 'Math.random()'], more);
  assert.notEqual(await ask({ slow: 1e6 }), await ask({ slow: 1e6 }));
  const first = await ask({ slow: 0 });
  assert.equal(await ask(), first);
  assert.notEqual(await ask({ fresh: true }), first);
  const file = path.join(home, 'answers.json');
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const one of Object.values(kept)) one.at -= 11 * 60 * 1000;
  fs.writeFileSync(file, JSON.stringify(kept));
  assert.notEqual(await ask(), first);
});

test('a server that answers late is not called absent', () =>
  using(
    { '/v1/models': (_, response) => void response.writeHead(200) },
    (one) =>
      assert.rejects(
        findNamed(one.url, { timeout: 200 }),
        /no answer in 0.2 seconds. Something is there/,
      ),
  ));

// A stand-in LM Studio whose load request never gets an answer. The model
// turns up in its list when come() is called.
function slowStudio(key, answer = () => {}) {
  const model = fake.studioModel(key);
  const other = fake.studioModel('made-up/other', {
    loaded_instances: [{ id: 'other:1', config: { context_length: 4096 } }],
  });
  const loads = [];
  return {
    loads,
    come: () =>
      (model.loaded_instances = [
        { id: `${key}:1`, config: { context_length: 8192 } },
      ]),
    routes: fake.studio([model, other], {
      '/api/v1/models/load': (body, response) => {
        loads.push(body);
        // Taken, and not answered yet.
        response.writeHead(200);
        response.flushHeaders();
        answer(response);
      },
    }),
  };
}
const loadTarget = (url, model) => ({
  url,
  model,
  key: model,
  kind: 'LM Studio',
  loaded: false,
});

test('a slow load is not a failure, and is not started twice', () => {
  const slow = slowStudio('made-up/slow');
  return using(slow.routes, async ({ url }) => {
    const load = (wait) =>
      run([
        'load',
        '--model',
        'made-up/slow',
        '--wait',
        wait,
        '--endpoint',
        url,
      ]);
    const first = await load('0.01');
    assert.equal(first.code, 1);
    assert.match(first.stderr, /still loading .* isn't a failure/);
    assert.match(first.stderr, /sharing its memory: other:1/);
    const list = await run(['list', '--endpoint', url]);
    assert.doesNotMatch(list.stdout + list.stderr, /failed to load/);
    const second = await load('0.01');
    assert.match(second.stderr, /may still be running, so this waits for it/);
    assert.equal(slow.loads.length, 1);
    slow.come();
    assert.equal((await load('0.01')).code, 0);
    assert.equal(slow.loads.length, 1);
  });
});

test('a model that turns up in the list counts, whatever the request says', () => {
  const quiet = slowStudio('made-up/quiet');
  const wrong = slowStudio('made-up/wrong', (response) => response.destroy());
  return using([quiet.routes, wrong.routes], async (one, two) => {
    setTimeout(quiet.come, 300);
    setTimeout(wrong.come, 300);
    const [first, second] = await Promise.all([
      ready(loadTarget(one.url, 'made-up/quiet'), { minutes: 1, look: 50 }),
      ready(loadTarget(two.url, 'made-up/wrong'), { minutes: 1, look: 50 }),
    ]);
    assert.equal(first, 'made-up/quiet:1');
    assert.equal(second, 'made-up/wrong:1');
  });
});

test('a load that failed is one the server refused, and stays refused', () =>
  using(
    fake.studio([fake.studioModel('made-up/huge')], {
      '/api/v1/models/load': (_, response) => {
        response.writeHead(500);
        response.end('{"error":{"message":"not enough memory"}}');
      },
    }),
    async ({ url }) => {
      await assert.rejects(
        ready(loadTarget(url, 'made-up/huge'), { look: 20, doubt: 100 }),
        /didn't load .* not enough memory/,
      );
      const after = await run(['load', '--endpoint', url]);
      assert.match(after.stderr, /didn't load there on/);
    },
  ));
