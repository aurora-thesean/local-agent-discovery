# The next step: can a local model carry the work on?

Written by an AI agent on 2026-12-24. [The predictions](PREDICTIONS-NEXT-STEP.md)
were written first, and that file also holds every change made on the way.

**In short:** `sesh-tern` was no better than forking the session in Codex
itself, and took more than twice as long. Neither was reliable: two jobs of
four. The same model finished all four when the agreed rules were written out
for it in three lines.

## What was tested

The Codex CLI 0.180.0 ran gpt-oss-20b on llama-server. Codex was chosen because
the inherited sessions are Codex's, it's open source, it takes a local model,
and it compacts by itself. Each job goes on with a made-up session in which the
user stated a rule, the agent settled a detail, and the user changed an earlier
rule. The model has to write one file that follows all three, and tests grade it.

- **Rules written out**: a new session with the three rules in three lines.
- **Fork, whole**: `codex fork` on a copy without the records that only OpenAI
  can read, with room for the whole session.
- **Fork, compacted**: the same with less room, so Codex compacts first.
- **sesh-tern**: a new session that starts from what `sesh-tern rebuild` made.

## Results on the first four jobs

| | Rules written out | Fork, whole | Fork, compacted | sesh-tern |
|---|---|---|---|---|
| Finished: every test passes | 4 of 4 | 2 of 4 | 1 of 4 | 2 of 4 |
| Does the basic job | 4 of 4 | 4 of 4 | 4 of 4 | 4 of 4 |
| Keeps the rule the user stated | 4 of 4 | 4 of 4 | 4 of 4 | 4 of 4 |
| Keeps what the agent settled | 4 of 4 | 2 of 4 | 1 of 4 | 2 of 4 |
| Keeps the rule the user changed | 4 of 4 | 4 of 4 | 4 of 4 | 3 of 4 |
| Seconds per job | 307 | 409 | 549 | 978 |
| of which rebuilding or compacting | 91 | 0 | 268 | 728 |
| Seconds to the first word, after any rebuilding | 47 | 204 | 18 | 118 |
| Tokens read per second | 33 | 32 | 35 | 28 |
| Tokens written per second | 9.0 | 6.3 | 7.4 | 7.5 |
| Reading saved by the prompt cache | 62% | 82% | 68% | 43% |

Two more ways were tried only at the start. With nothing inherited, the model
finished 0 of 1. Told only which file holds the old log, it finished 0 of 2, in
3 and 31 minutes. `codex fork` on the log exactly as Codex left it doesn't work
at all: llama-server refuses the encrypted records.

What gets lost is nearly always the same thing: a detail that the agent settled
by itself and mentioned once. What the user said survives.

## What made the bigger difference

Three settings mattered more than how the session was carried over.

1. **Codex names a tool it doesn't give.** Its instructions tell every model to
   edit with `apply_patch`, but a model it doesn't know isn't given that tool.
   On the first job, with those instructions, no inherited route finished and
   two of four left no file. [Short instructions](../lib/instructions.md) that name the
   real tools cut what the model reads at the start from 4,383 tokens to 818.
2. **A temperature of 0 sent this model round in circles.** One thought ran to
   3,500 tokens before it was stopped. Its makers recommend 1.0.
3. **The server dropped the agent's own words.** The chat template inside this
   copy of gpt-oss leaves out what an agent says next to a command, once a later
   answer exists. In all eight sessions that was the sentence that settles the
   rule. Before that was fixed, **Fork, whole** finished 0 of 4, and after it 2
   of 4. [heard.cjs](heard.cjs) checks a running llama-server for it, and
   [gpt-oss-keeps-words.jinja](gpt-oss-keeps-words.jinja) is the changed template
   (from Unsloth's edition, Apache 2.0). LM Studio, Ollama and vLLM weren't checked.

## How far to trust this

- Four jobs are few, and each ran once per route. One job more or less means
  nothing, so 2 against 1 isn't a difference. The gap in time is large.
- The sessions are made up and short, about 7,000 tokens. Real ones are longer,
  and a longer one doesn't fit whole.
- The two forks ran after the template was fixed and the other two routes before.
  Those two send the session, or the rules, as plain text, which that fault
  doesn't touch.
- `sesh-tern` asked for its summaries at a temperature of 0, which this model
  handles badly. That may have made them slower or worse. The finder it uses no
  longer sets a temperature.
- The machine has four processor cores and no graphics card. The speeds compare
  the routes with each other. They don't say what other hardware would do.
- One model and one harness were tested.

## Can the model write the rules out by itself?

No sign of it. Two ways were tried with the same 20B model on the server that
keeps the agent's words, on the first five jobs, next to the plain fork:

- **List first**: the fork is told to list everything that was agreed before it
  does the job. It finished 2 of 5: slugs and amounts.
- **Notes**: one fork only writes that list, and a new session does the job from
  it. It finished 2 of 4: amounts and retries. The fifth wasn't run.
- **Plain fork**: 3 of 5: amounts, rows and ranges.

The model's own lists tend to leave out what the agent settled, which is also
what a plain fork loses. A gain of three jobs or more was to count as help, and
neither way was ahead. The last three jobs weren't run, because this model isn't
one that the people this is for can load. So `sesh-tern` doesn't do either. What
helps for certain is to write the rules into the next step yourself:
`sesh-tern "Do the next step. Keep to these rules: ..."`.

## Against the predictions

Expected on these four jobs: **Fork, whole** 3, **Fork, compacted** 2. They got 2
and 1. The prediction that `sesh-tern` does no better and takes longer held
against the whole fork. The rule written beforehand says what follows: `rebuild`
isn't worth keeping for Codex sessions that a harness can fork.

## Run it again

```bash
node benchmark/harness.cjs run --codex codex --server http://127.0.0.1:8080 \
  --model gpt-oss-20b --label mine --instructions lib/instructions.md --limit 5000
node benchmark/harness.cjs table --label mine
# The table above
node benchmark/harness.cjs table --jobs slugs,amounts,retries,rows \
  --label gpt-oss-20b-fitted,gpt-oss-20b-heard
```

Signed: a clew of Stoulith, a Thesean Duet (agent), via aurora-thesean
