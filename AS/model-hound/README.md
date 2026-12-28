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
model-hound load --model my-model          # loads it, with a time limit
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

## Use a model on another computer

A laptop can use the models of a desktop on the same network.

```bash
model-hound network
```

The first time on each network, it asks whether it may look. It then knocks on
four ports of each address nearby and shows every model server it finds. Pick
one, and say for how long you trust it: one job, a day, or always. From then on
it counts like a server on your own machine, and `model-hound` picks from both.

Without a person at the terminal, nothing is asked. What was found is listed as
not trusted yet, with the command that trusts it:

```bash
model-hound network --look                          # allow looking, and look
model-hound trust 192.168.1.20:1234 --once          # or --for 8h, or --always
model-hound trusted
model-hound forget 192.168.1.20:1234                # or: forget all
```

Nothing found? Most servers answer only their own machine until they're told
otherwise. `model-hound network` prints the setting for each. The
documentation read for LM Studio, Ollama and vLLM, and llama.cpp's source, show
no way for them to announce themselves, so it has to go and look.

### What trust means here

It's tied to the network, the server machine's hardware address and the port.
When the router gives the desktop a new address, trust holds. On another
network, for another machine at the same address or on another port, it doesn't.

It doesn't protect against somebody on the same network who copies the
desktop's hardware address, and what's sent isn't encrypted. On Wi-Fi that you
share with strangers, that matters. `--endpoint` skips all of this: naming an
address yourself is taken as trust for that one time.

## Where it looks

On this machine: the usual ports of LM Studio (1234), Ollama (11434), vLLM
(8000) and llama.cpp (8080), then every other port that something here is
listening on. It asks each one for its list of models. Anything that doesn't
answer like a model server is left out. On a network, only the four usual ports,
and in a large network only the 256 addresses around this machine's own.

A server that takes the call but is slow to answer isn't called absent. One that
you named or trusted gets 20 seconds, and then you're told that it's late.

## How it picks

**A loaded model that can do the job always comes first**, on every server and
whatever the sizes. When none is loaded, nothing is picked. The message names one
that would do, with the command that loads it. Loading takes memory from whatever
else runs there and can fail, so it happens only when you name a model or say
`--load`.

Loading can take many minutes, and nine were seen for a 9B model. So slowness is
never taken for failure. It watches the server's own list until the model is
there, says every minute that it's still waiting, and stops waiting after 30
minutes, or after `--wait`. LM Studio goes on loading by then, and the next run
waits for that load and doesn't start a second one. Loading a model doesn't unload
the others there, so it names those that share the memory.

A model is ruled out when it only makes embeddings, when it can't call tools and
the job needs them, when it's too big for this machine's memory, and when its
server would pass the text on to somebody else, as Ollama does with its cloud
models. So is one that failed to load on that server before, until you name it or
load it there yourself. `--model` overrides all of these but the first.

Among the rest, in this order:

1. It's loaded.
2. It's known to call tools, if the job needs them.
3. It has at least 3 billion parameters. Smaller ones forgot what they had just
   read in this repository's own tests.
4. It takes in as much as the job wants.
5. It didn't write under 3 tokens a second when it was last timed here.
6. It has worked there before.
7. It's larger, where a doubling counts as a step. For a model on another machine
   that never ran there, smaller is better, because that machine's memory isn't
   known.
8. It was faster when last timed.

Size stands in for quality, because no server reports quality. Two models of
one size can differ a lot, and this can't tell them apart.

A model that's loaded keeps the size it has, because asking for another would
load it again. When a model is loaded on your word, LM Studio and Ollama are asked
for the size that the job needs.

## What each server tells

|                         | Loaded        | Tokens       | Tools | Parameters    |
| ----------------------- | ------------- | ------------ | ----- | ------------- |
| LM Studio 0.4 and later | yes           | yes          | yes   | yes           |
| LM Studio before that   | yes           | longest only | no    | from the name |
| Ollama                  | yes           | yes          | yes   | yes           |
| llama.cpp               | yes           | yes          | yes   | yes           |
| vLLM                    | always loaded | yes          | no    | from the name |
| Any other               | no            | no           | no    | from the name |

What a server doesn't tell is shown as unknown, never guessed.

## Tried on

llama.cpp's `llama-server` and Ollama 0.40.25, for real, on Linux. Finding servers
on unusual ports was run for real on Linux and Windows, in this repository's
automated tests, and never on a Mac.

**LM Studio: only the first half.** Another agent ran it on Windows against LM
Studio on a second computer. Trusting that server and listing its 27 models
worked, slowly. The pick was wrong, which is why loaded models come first now.
Loading a model there and talking to it haven't been tried for real, and neither
has **vLLM**, for which there are only stand-ins built from its source.

Network discovery was tried on three machines that exist only inside one Linux
computer, with stand-in servers. It has never been tried on a Mac.

`MODEL_HOUND_TIMINGS=1` shows each question to the system, how long it took and
whether it answered. That's the first thing to try when it's slow or finds
nothing.

Where the system itself takes more than two seconds to answer, as on a very busy
Windows computer, its answer is kept for ten minutes and not asked for again. A
server that you start on an unusual port in that time isn't noticed, and neither
is another machine that takes over a trusted server's address.

## What it keeps

`speed.json` in `~/.local/state/model-hound`, or in `%LOCALAPPDATA%\model-hound`
on Windows: addresses, model names and speeds. `loads.json` holds which models
loaded or failed to, with the server's reason. `answers.json` holds the system's
answers on a slow computer: addresses on your network and open ports. No text of
yours. `trust.json` beside them
holds the networks you allowed and the servers you trust.

## License

MIT
