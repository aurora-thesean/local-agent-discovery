# sesh-tern

Carry on, in an open model that you run, with work that began in Codex or
Claude Code.

When a coding agent runs out of room, it compacts: it swaps the conversation so
far for a summary and goes on. A long session is a chain of such windows.
Two things go wrong when you take one elsewhere:

- **A flat copy loses the chain.** It hands over one long conversation, and a
  model with a small window only gets the end of it.
- **Some summaries can't leave.** Codex, used with OpenAI's own service, stores
  its summaries encrypted. No other model can read them.

`sesh-tern` keeps the chain, says which summaries can't be read, and can have
your own model write them again from the recorded messages.

> **For a Codex session, try Codex's own fork first.** In a test where a 20B
> local model had to finish the work, `codex fork` did as well as `sesh-tern` in
> less than half the time. Neither was reliable, and three lines with the agreed
> rules beat both. [The results](benchmark/RESULTS-NEXT-STEP.md) say what to set up.

## Try it

You need Node.js 20 or newer. There is nothing else to install.

```bash
npm install -g github:TOOLS-OF/local-agent-discovery
sesh-hound                               # find a session in this folder
sesh-tern show path/to/session.jsonl
```

```text
Agent:          codex (made-up-model)
Windows:        4
Summaries:      3 encrypted
Steps:          28, with 8 user messages and 12 tool calls
Continuations:  0
Not carried:    3 encrypted summaries
```

Then start a model in LM Studio, Ollama, llama.cpp or vLLM. `sesh-tern` finds it
with [model-hound](../model-hound/README.md), picks one with room for the
session, and says which and why:

```bash
# Only if summaries are encrypted or missing. Your model writes one for each
# compaction, which can take minutes on a machine without a graphics card.
sesh-tern rebuild session.jsonl --out work.atif.jsonl

sesh-tern continue work.atif.jsonl --out work-2.atif.jsonl \
  --prompt "Where does this stand, and what is the next step?"
```

The reply is printed and added to the new file as a continuation that points
back at the original. Continue from that file and the chain grows.

`sesh-tern context` prints exactly what would be sent and sends nothing.

## Where your session goes

`show`, `export` and `context` work on your disk only. `rebuild` and `continue`
send session text to one model server: one on this machine, one on your network
that you trusted with `model-hound`, or the one you name with `--endpoint`. The
address is printed before anything is sent. A model that its server runs in a
cloud is used only if you name it.

An exported file holds what the session held. If a key or password was printed
in the session, it's in the export too.

## The format

Exports are [ATIF 2.0](https://github.com/harbor-framework/atif), an open
format for agent sessions, and pass its own `atif validate`. Each compaction is
a step with the range it replaced. What ATIF has no field for sits under
`io.github.tools-of.sesh-tern`: whether a summary was `readable`, `encrypted`,
`missing` or `rebuilt`, and which messages the agent kept word for word.

`sesh-tern` also reads ATIF 2.0 files made by other tools. ATIF's own Python
package converts Codex and Claude Code sessions as well, and more agents
besides. In version 2.0.0 it records that a Codex compaction happened, but not
that its summary was encrypted or which messages Codex kept.

## What a move keeps and loses

| | |
|---|---|
| Kept | Messages, tool calls with their results, visible reasoning, compactions, readable summaries |
| Counted, not carried | Images and audio, encrypted reasoning and summaries, subagent messages, branches you went back on |
| Shortened for the model, whole in the file | Tool results over 1,500 characters and tool arguments over 600 |

`continue` gives the model the record as text. The model can answer and plan.
It can't run the original agent's tools.

## Does keeping the chain help?

In a test on eight made-up sessions, a 4B open model with little room answered:

| | Right answers | Tokens read |
|---|---|---|
| Flat copy, newest messages only | 40 of 64 | 2,214 |
| Flat copy, cut by length and summarised | 51 of 64 | 1,706 |
| Chain kept, summaries rebuilt by that model | 57 of 64 | 1,816 |
| The whole session, no limit | 63 of 64 | 5,360 |

If your model has room for the whole session, you don't need the chain. It was
faster too: writing the summaries and answering eight questions took 258 seconds
on that machine, against 126 for reading the whole session. The work pays back
only when a session doesn't fit, or when you use the rebuilt file many times. A 1.7B
model gained much less. [The full results](benchmark/RESULTS.md) say how far to
trust this and what gets lost.

## Limits

- The Codex reader follows Codex's published source and the Claude Code reader
  follows the format as ATIF documents it. The tests use made-up sessions.
- The test above asks questions. [Another one](benchmark/RESULTS-NEXT-STEP.md) has a
  local model do the work, and there `sesh-tern` gained nothing over a fork.
- `--budget` counts tokens by estimate, about 3.6 characters to one.
- Copilot sessions aren't read yet.

## License

MIT
