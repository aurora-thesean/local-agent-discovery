# model-hound

Finds the model servers that are running and picks a model for the job, so that
nobody has to type an address or a model name.

```bash
npm install -g github:TOOLS-OF/local-agent-discovery
model-hound
```

```text
Ollama at http://127.0.0.1:11434
  made-qwen3:1.7b  (1.7B, tools, 40960 tokens, not loaded)

llama.cpp at http://127.0.0.1:8140
  qwen3-4b-2507  (4B, tools, 16384 tokens, loaded)

Picked qwen3-4b-2507 on llama.cpp at http://127.0.0.1:8140: 4B, takes in 16384 tokens, already loaded, never timed here.
```

You need Node.js 20 or newer. There is nothing else to install.

## Say what the job needs, if you know

```bash
model-hound pick --tools --context 32000   # only the pick
model-hound pick --json                    # for programs and agents
model-hound time                           # times the pick and remembers it
```

`--endpoint` and `--model` override the choice. Exit code 1 means nothing fits,
and the message says what was tried and what would help.

From Node.js:

```js
const { choose, createChat } = require('model-hound');
const { target, why } = await choose({ context: 32000, tools: true });
const { text, speed } = await createChat(target)([
  { role: 'user', content: 'Hello' },
]);
```

## Where it looks

On this machine only: the usual ports of LM Studio (1234), Ollama (11434), vLLM
(8000) and llama.cpp (8080), then every other port that something here is
listening on. It asks each one for its list of models. Anything that doesn't
answer like a model server is left out.

## How it picks

A model is ruled out when it only makes embeddings, when it can't call tools and
the job needs them, when it's too big for this machine's memory, and when its
server would pass the text on to somebody else, as Ollama does with its cloud
models. Name such a model with `--model` and it's still refused.

Among the rest, in this order:

1. It's known to call tools, if the job needs them.
2. It has at least 3 billion parameters. Smaller ones forgot what they had just
   read in this repository's own tests.
3. It takes in as much as the job wants.
4. It didn't write under 3 tokens a second when it was last timed here.
5. It's larger, where a doubling counts as a step.
6. It's already loaded.
7. It was faster when last timed.

Size stands in for quality, because no server reports quality. Two models of
one size can differ a lot, and this can't tell them apart.

Ollama gives a model room for 4,096 tokens unless it's told otherwise, by its own
FAQ. `createChat` asks Ollama, and LM Studio when a model isn't loaded yet, for
the size that the job needs.

## What each server tells

| | Loaded | Tokens | Tools | Parameters |
|---|---|---|---|---|
| LM Studio 0.4 and later | yes | yes | yes | yes |
| LM Studio before that | yes | longest only | no | from the name |
| Ollama | yes | yes | yes | yes |
| llama.cpp | yes | yes | yes | yes |
| vLLM | always loaded | yes | no | from the name |
| Any other | no | no | no | from the name |

What a server doesn't tell is shown as unknown, never guessed.

## Tried on

llama.cpp's `llama-server` and Ollama 0.40.25, for real, on Linux. **LM Studio
and vLLM only on stand-ins** built from LM Studio's documentation and vLLM's
source. Finding servers on unusual ports was run for real on Linux and Windows,
in this repository's automated tests, and never on a Mac.

## What it keeps

`speed.json` in `~/.local/state/model-hound`, or in `%LOCALAPPDATA%\model-hound`
on Windows: addresses, model names and speeds. No text.

## License

MIT
