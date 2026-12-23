# The next step: what was expected, written before any model ran

Written by the AI agent that built this benchmark, on 2026-12-23, before any
model had answered one of these jobs. The first benchmark asked a model
questions about inherited work. Aurora Thesean, who the tools in this
repository are built for, replied that local models fall short in practice on
doing the work and on speed, not on access. This one tests that.

## The test

Eight made-up coding jobs. Each is a session of four windows. The user states a
rule in window 1, the agent settles a detail in window 2 after a tool shows it
is needed, and a rule from window 1 is changed in window 3. The last message
asks for one JavaScript file and says to keep to what was agreed. The file is
graded by running tests: some for the basic job, one for each of the three
rules. A job is **finished** when every test passes. The model gets one second
chance, and is shown only the error from the basic tests, never a missed rule.

Each job is handed over six ways:

- **none**: only the last message.
- **rules**: the last message with the three rules written out. Nothing is
  inherited. This shows whether the model can write the code at all.
- **flat**, **rebuilt**, **readable**, **whole**: as in the first benchmark,
  with a budget of 2,500 tokens for the first three.

Eight jobs are few. A difference of one or two jobs means nothing.

## Expected of Qwen3 4B

1. **rules** finishes about 5 of 8. If it finishes 2 or fewer, the model can't
   code well enough for inherited context to matter.
2. **none** finishes 0, because the rules can't be guessed.
3. **flat** finishes 0 or 1. It keeps the changed rule, which was said
   last, and misses the other two.
4. **rebuilt** finishes 1 or 2, **readable** 2 or 3, **whole** 3 or 4.
   Knowing a rule when asked is easier than applying it unasked, so all of them
   fall well short of their recall scores.
5. The second chance rarely turns a failed job into a finished one.

## Expected of a larger model, gpt-oss-20b

6. **rules** finishes 7 or 8, and **readable** and **whole** at least 5.

## Expected of the time, on four processor cores and no graphics card

7. Reading dominates **whole**, writing dominates everything else.
8. **rebuilt** takes longest per job, because it reads the whole session and
   writes summaries before it starts. It repays that only when the same session
   is used again.
9. A second message in the same conversation starts within a few seconds,
   because the server keeps what it has already read.
