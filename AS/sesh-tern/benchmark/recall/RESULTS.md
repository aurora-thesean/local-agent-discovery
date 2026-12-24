# What an open model still knows after the move

Measured on 2026-12-23 and written by the AI agent that built the tool. The
[predictions](PREDICTIONS.md) came first. Every reply is in
[results/](results/) as it came.

> This test is about a version of `sesh-tern` that is gone. The code that ran it
> is at [87909c3](https://github.com/aurora-thesean/local-agent-discovery/tree/87909c3/AS/sesh-tern).

## In short

- **A flat copy lost what was said early.** With room for about 2,200 tokens,
  the 4B model answered 40 of 64 questions. It never knew which file the user
  had said not to touch.
- **Keeping the chain helped it.** The same model got 48 of 64 with the
  summaries still encrypted, and 57 of 64 after it rewrote them itself. It read
  fewer tokens to do so.
- **Part of that gain comes from summarising at all.** Cutting the flat copy
  by length and summarising the pieces got 51 of 64.
- **A model with room for everything doesn't need this.** Reading the whole
  session, three times as much, got 63 of 64.
- **The smallest model gained little.** The 1.7B model went from 39 to 45.

## The test

A script made up eight coding sessions of four context windows each, in the
Codex format, and planted facts at known places. Each session was moved six
ways, and the model was asked the same eight questions after each.

| Way       | What the model was given                                                                        |
| --------- | ----------------------------------------------------------------------------------------------- |
| flat      | The newest messages that fit, compactions ignored                                               |
| encrypted | The chain, with summaries it can't read, and the user's messages that Codex keeps word for word |
| by size   | A flat copy cut by length, each piece summarised by the model itself                            |
| rebuilt   | The chain, after `sesh-tern rebuild` had the model write the missing summaries                  |
| readable  | The chain, with the source agent's summaries in plain text                                      |
| whole     | The entire session, with no limit                                                               |

All but **whole** had the same budget: 2,500 tokens by estimate, which came to
1,600 to 2,200 as the model counts them.

## Qwen3 4B

| Question, and where the answer was          | flat      | encrypted | by size   | rebuilt   | readable  | whole     |
| ------------------------------------------- | --------- | --------- | --------- | --------- | --------- | --------- |
| File not to change (window 1, user)         | 0/8       | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       |
| Current port (window 1, changed in 3, user) | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       |
| Error code (window 2, tool and agent)       | 0/8       | 0/8       | 3/8       | 1/8       | 5/8       | 8/8       |
| Retry limit (window 2, agent)               | 0/8       | 0/8       | 0/8       | 8/8       | 7/8       | 8/8       |
| Release tag (window 3, user)                | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       |
| Tests passed (window 4)                     | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       |
| Next option to add (window 4)               | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       | 7/8       |
| Something never said                        | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       | 8/8       |
| **All**                                     | **40/64** | **48/64** | **51/64** | **57/64** | **60/64** | **63/64** |
| Tokens read, on average                     | 2,214     | 1,827     | 1,706     | 1,816     | 1,705     | 5,360     |

Every miss was "unknown". It never made a value up or gave the old port.

## Qwen3 1.7B

|                         | flat      | encrypted | by size   | rebuilt   | readable  | whole     |
| ----------------------- | --------- | --------- | --------- | --------- | --------- | --------- |
| **All**                 | **39/64** | **43/64** | **42/64** | **45/64** | **48/64** | **50/64** |
| Tokens read, on average | 2,218     | 1,831     | 1,903     | 2,004     | 1,709     | 5,364     |

This model often said "unknown" with the answer in front of it: even with the
whole session it never found the retry limit.

## What's lost in the move

- **Encrypted summaries and reasoning are gone for good.** A rebuilt summary is
  new text from the recorded messages, and it's marked as rebuilt.
- **A rebuilt summary drops things.** The model could still give the error
  code in one session of eight, against five with the source's own summaries.
- **Rebuilding was slower than reading everything.** For one session and eight
  questions, with the work of writing three summaries counted, the average was:

  | Seconds | flat | by size | rebuilt | readable | whole |
  | --- | --- | --- | --- | --- | --- |
  | Qwen3 4B | 44 | 316 | 258 | 31 | 126 |
  | Qwen3 1.7B | 19 | 127 | 91 | 15 | 53 |

  That's on four processor cores with no graphics card. Rebuilding pays back only
  when a session doesn't fit, or when its result is used many times.
- **The original agent's tools don't come along.** These were questions about
  the work. Nothing here measures whether the model can do the next step.

## How far to trust this

- The eight sessions share one storyline with different facts and filler. Read
  8/8 as "every time in this story", not as eight different kinds of work.
- The planted facts are clean and short. Real sessions are longer and messier.
- The "source agent" was the same 4B model. A large closed model would
  probably write better summaries, which would raise **readable**.
- **by size** was added after seeing the first answers. Its prediction was
  written before any answer of its kind.
- One grading rule changed after the replies were read: an option named
  without its dashes now counts as right. It applies to every way. It added
  seven or eight right answers to each of the 1.7B model's columns and none to
  the 4B model's.

## Run it again

Any chat-completions server will do. These runs used llama.cpp through
llama-cpp-python 0.3.38, with Q4_K_M files of Qwen3 4B Instruct 2507 and
Qwen3 1.7B from Docker's model catalog. Move `results/` aside first, or
finished rows are skipped.

```bash
# at 87909c3
node benchmark/run.cjs summaries --endpoint http://localhost:8080 --sessions 8
node benchmark/run.cjs answers --endpoint http://localhost:8080/v1 --label mine
node benchmark/run.cjs table --label mine
```

For Qwen3 1.7B, add `--suffix /no_think` to the second command.
