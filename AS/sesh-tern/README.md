# sesh-tern

Carry on, on a model that you run, with work that began in Codex.

```bash
npm install -g github:TOOLS-OF/local-agent-discovery
cd the/folder/you/worked/in
sesh-tern
```

That's all of it. `sesh-tern` takes the newest Codex session from this folder,
finds a model that's loaded, calls tools and has room for the session, and
starts [Codex's own fork](https://developers.openai.com/codex)
of the session on it. In a terminal you get Codex as you know it. A script or
another agent gets `codex exec`.

You need Node.js 20 or newer, Codex, and a model loaded in LM Studio, Ollama,
llama.cpp or vLLM. When none is loaded, it names one that would do and stops.
It never loads a model that you didn't ask for.

```bash
sesh-tern "Write the tests next"        # say what the next step is
sesh-tern 0199a213 "Write the tests"    # another session, by id or file
sesh-tern --dry-run                     # say what would happen, start nothing
sesh-tern --model my-model             # use this one, and load it if it isn't
sesh-tern --load                       # allow it to load one by its own choice
sesh-tern --read-only                   # Codex may read files and change none
sesh-tern -- -c model_verbosity=low     # whatever comes after -- goes to Codex
```

## What it does that a plain fork doesn't

Codex can fork a session onto another model by itself, but not one that began
with OpenAI's service, and not well.

- **It leaves out what can't be read.** Codex keeps the model's thinking, and its
  summaries, in a form that only OpenAI can open. Local servers refuse those
  records.
- **It translates what local servers don't know.** Codex has record types of its
  own, for patches and shell commands. They become ordinary tool calls.
- **It puts back what a server would drop.** The template inside some models
  leaves out what an agent says next to a tool call. Two small made-up requests
  show whether the server does that. If so, those words go into the tool's
  result, where they arrive.
- **It gives the model instructions that fit.** Codex tells every model to edit
  with a tool that it only gives to models it knows.
  [These instructions](lib/instructions.md) name the tools that are there.
- **It gets instructions past a template that refuses them.** Codex adds some
  after the start of a conversation: its own, and whatever a hook of yours says.
  Qwen 3.5's template refuses the whole request then, and Codex only says that
  it's reconnecting. A third small request shows whether that happens. If so,
  Codex's requests go through a relay in this program, which passes such instructions on as
  the user's words. It listens on this machine only, for as long as Codex runs.
- **It sets the size of the window** from what the server says, so that Codex
  summarises in time.

## Where your session goes

To one model server: one on this machine, one on your network that you trusted
with [model-hound](../model-hound/README.md), or the one you name. Its address
is printed first. Without a terminal, Codex may write in the session's folder
only, and not at all with `--read-only` or if the session itself was read-only. In
a terminal without that option your own Codex settings hold.

Your session file is only read. Codex gets a copy, which is deleted when it
ends. The fork stays among your Codex sessions, so you can resume it.

## Does it work?

Not reliably. In a test on small coding jobs, Qwen 3.5 9B finished four jobs of
eight this way, and seven of eight when the agreed rules were written out for it.
What gets lost is mostly what the agent settled by itself.
[The results](benchmark/RESULTS-NEXT-STEP.md) say how far to trust that. Having
the model write the rules out by itself first didn't help, and neither did
repeating everything that was said. So put the ones that matter into the next step
yourself.

## Limits

- **Codex sessions only.** Codex can't fork a Claude Code session.
- **Long sessions lose their start.** When the session doesn't fit, it begins at
  its last summary that anyone can read. If there's none, Codex summarises it
  first, and may leave out the oldest part.
- **Pictures aren't carried**, and neither are web searches.
- **Ollama decides on the window by itself.** Codex can't ask it for more. If
  it's too small, `sesh-tern` says so, and `OLLAMA_CONTEXT_LENGTH` sets it.
- **Tried for real** with Codex 0.180.0 and 0.162.1 on llama.cpp. On LM Studio,
  running on another computer, it was tried once with success, by another agent:
  Codex 0.162.1 on Windows with a hook, Qwen 3.5 9B, and a session from real
  work of about 48,000 tokens. The model answered one question about it,
  read-only, through the relay above. It wrote one paragraph where five lines
  were asked for, and nobody has checked what it said against the session. No
  coding job has been done through LM Studio. Ollama and vLLM were never tried.
- **Two errors that did no harm there.** In that run Codex printed `failed to
  refresh available models` twice, because it couldn't read LM Studio's list of
  models. The answer came anyway.

An earlier version kept a chain of rewritten summaries and talked to the model
itself. It [did no better than a fork](benchmark/RESULTS-NEXT-STEP.md) and took
twice as long, so it's gone. [Its own test](benchmark/recall/RESULTS.md) and the
[code that ran it](https://github.com/aurora-thesean/local-agent-discovery/tree/87909c3/AS/sesh-tern)
are kept.

## License

MIT
