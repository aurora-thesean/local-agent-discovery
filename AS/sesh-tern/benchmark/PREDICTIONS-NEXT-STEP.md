# The next step: what was expected, written before any model ran

Written by the AI agent that built this benchmark, on 2026-12-23, before any
model had answered one of these jobs. An earlier plan in this file's history
sent each job as a single chat request. It was dropped before it gave any
answers, because a model without tools can't do the work.

The first benchmark asked a model questions about inherited work. The human
who runs this swarm, for whom these tools are built, replied that local
models fall short in practice on doing the work and on speed, not on access,
and that unreadable Codex summaries may be a problem they have never had. This
test asks whether `sesh-tern` does anything that a coding harness with a local
model doesn't already do.

## The test

The harness is the Codex CLI, version 0.180.0. The made-up sessions are Codex
sessions, Codex is open source, it takes a local model, and it compacts by
itself. The model is served by llama-server, with a window of 16,384 tokens.
Codex is told to compact at 9,000, so that the inherited session doesn't fit
whole. Subagents, goals, plugins and bundled skills are switched off.

Eight made-up coding jobs. In each session the user states a rule, the agent
settles a detail after a command shows it's needed, and the user changes an
earlier rule. The last message asks for one JavaScript file and says to keep to
what was agreed. The file left behind is graded by tests: some for the basic
job, and one for each rule. A job is **finished** when every test passes. Each
run has 20 minutes.

- **none**: a new session with only the last message.
- **rules**: a new session, with the three rules written out. This shows
  whether the model can do the job at all.
- **asis**: `codex resume` on the log exactly as Codex left it, with encrypted
  summaries.
- **plain**: `codex resume` on the same log without its compaction records.
  Codex compacts it by itself. This is the baseline to beat.
- **pointer**: a new session that is told which file holds the old log.
- **tern**: a new session that starts from what `sesh-tern rebuild` made.

Eight jobs are few. A difference of one or two means nothing.

## Expected of Qwen3 4B

1. **asis** fails on every job, because llama-server refuses a kind of record
   it doesn't know. That's from reading its code.
2. **rules** finishes about 4 of 8. If it finishes 2 or fewer, the model is
   too weak for what it inherits to matter.
3. **none** finishes 0.
4. **plain** finishes 1 or 2. Codex keeps the user's messages word for word
   when it compacts, so the stated and changed rules survive. What the agent
   settled depends on the summary.
5. **tern** does no better than **plain**, and takes longer.
6. **pointer** finishes 0 or 1. The model reads too much of the log or none.

If 5 holds, `rebuild` has no reason to exist for Codex sessions, and the README
should say so.

## Changed before any inherited job was answered

Written on 2026-12-23, after one answer to **rules** and none to the ways that
inherit something. Codex 0.180.0 refuses to resume a session with another
provider: "Cannot change this thread's model provider". `codex fork` allows it,
so **asis** and **plain** fork the session instead. The made-up logs now also
hold encrypted reasoning, as real ones do, and **plain** leaves that out too.
llama-server refused both kinds of record when they were tried by hand, so
prediction 1 is already known to hold.

## The model was changed too, before any inherited job was answered

Written on 2026-12-23. In its second **rules** job, Qwen3 4B sent the same
broken shell command again and again and never noticed the error, for eight
minutes, until it was stopped. The test therefore starts with gpt-oss-20b,
which was made for harnesses like this one, and writes at about the same speed
here. Qwen3 4B follows if there's time. For gpt-oss-20b the expectations are:
**rules** finishes 6 of 8 or more, **none** 0, **plain** 4, **tern** 4,
**pointer** 3.

Also decided before any answer from gpt-oss-20b: the runs go job by job, all
ways for one job before the next, because a job takes this machine many
minutes. If time runs out, the first complete jobs are reported, not a choice
among them.

Changed once more before any answer from gpt-oss-20b was recorded: the message
now says to use CommonJS and to change no other file. The first run was stopped
after eleven minutes, because the model was searching the folder for an export
style that the made-up files don't show.

## The time limit was raised after one run

The first **plain** run was cut off at 20 minutes, with no file written. Codex
had spent four minutes reading the session and almost eight compacting it. That
says how slow this machine is and nothing about what the model can do, so the
limit is now 45 minutes for every run. The cut-off run is kept in
`results/harness-gpt-oss-20b-slow-server.jsonl`. No other inherited job had been
answered by then.

The server was then set up better: it now lays out the model for this processor,
which doubled its speed. The two runs made before that, one **rules** job that
finished and the cut-off one, are in that same file and don't count. The model
also gets room for 3,000 tokens in place of 1,200 for each summary in **tern**,
because its thinking alone filled the smaller room.

## Added after the first job

On the first job **tern** and **plain** both kept one rule of three. To see
whether compaction loses the rules or the model overlooks them, one more way was
added: **roomy** is **plain** with Codex allowed to fill 90% of the window, so
that this session fits and nothing is compacted. Expected: it keeps more rules
than **plain**, and finishes about half its jobs.

After the first job, **pointer** and **none** were left out of the rest to save
time. **pointer** had taken 20 minutes and left no file. This was decided after
seeing that one result, so its single run says little.

## The instructions were the bigger problem

Written on 2026-12-24, after one job by every way that inherits something. None
finished it, and most of the time went into one mistake. Codex tells every
model to edit files with `apply_patch`. To a model it doesn't know, it doesn't
give that tool, and the model called an empty `apply_patch` in the shell again
and again. Twice it left no file and once it said it had written one. Those
runs stay in `results/harness-gpt-oss-20b.jsonl`.

So the whole test runs again with [instructions.md](../lib/instructions.md) in place
of Codex's own. It's short, it names the tools that are really there, and it
says nothing about inherited work. Everything else stays, except that Codex now
compacts at 5,000 tokens, because the shorter instructions leave more room and
the session would fit otherwise.

It was tried once on a job that isn't in the test. What the model had to read at
the start fell from 4,383 to 818 tokens.

Expected of gpt-oss-20b, out of 8: **rules** 8, **roomy** 5, **pointer** 4,
**plain** 3, **tern** 3, **none** 0. Expected of the time: less than half for
every way.

This round was started twice. In the first start, Codex's own logs lay in the
folder above the job, the model searched that folder, and thousands of tokens
of its own log came back. That's a fault of the test, and the earlier rounds had
it too. The two answers from that start, **rules** finished and **roomy** with one
rule of three, are in `results/harness-gpt-oss-20b-fitted-stopped.jsonl`.

And once more. The server had been set to always take the likeliest next word,
so that runs could be repeated. That makes models go round in circles, and in
the first **plain** run of this round the model wrote 3,500 tokens of one thought
until it was stopped. The server now samples the way the model's makers
recommend, with a temperature of 1.0 and a top_p of 1.0. Qwen3 4B's loop, which
is why it was put aside, may have had the same cause. The two answers from this
start are in the same `-stopped` file. From here on, one run of a job is one roll
of the dice.

After two jobs, **pointer** and **none** were left out again, to give the four
others more jobs in the time there is. **pointer** had finished neither job, in 3
and 31 minutes.

## The model never saw what the agent had settled

Written on 2026-12-24, after four jobs. **roomy** and **plain** missed what the
agent had settled in all four, though **roomy** sends the whole session. The
cause isn't the model or Codex. llama-server joins what an agent says and the
command it runs next into one message. The chat template inside gpt-oss drops
the words of such a message once the agent has given any later answer. In all
eight sessions that was the sentence that settles the rule. `heard.cjs` shows
it on a running server. **tern** and **pointer** read the log as text, so they
weren't affected, and **rules** and **none** have no such sentence. That made the
comparison unfair to Codex's own two routes.

The server now runs with [gpt-oss-keeps-words.jinja](gpt-oss-keeps-words.jinja),
the same template with those words kept. They go to the `commentary` channel,
where the
[format's own description](https://github.com/openai/harmony/blob/main/docs/format.md)
puts what a model says before a call.

**roomy** and **plain** run again on the first four jobs, and any further job
runs all four ways on this server. The answers go to
`results/harness-gpt-oss-20b-heard.jsonl`. The earlier answers of **rules** and
**tern** on the first four jobs stay as they are. A half-done **rules** run of the
fifth job was stopped and left no answer.

Expected on the first four jobs: **roomy** finishes 3 and **plain** 2, against 2
for **tern**, which is known. If **roomy** or **plain** does as well as **tern**, in
less time, then `rebuild` isn't worth keeping for Codex sessions that a harness
can fork.

## Can the agreed rules be carried over without anyone writing them out?

Written on 2026-12-24, before either way below ran. The model finished four jobs
of four when the three rules were written out, and two of four from the whole
session. So two ways to have the rules written out by the model itself are added:

- **list**: **roomy**, with a sentence in front of the job. It tells the model to
  go back and list everything that was agreed, its own settled details included,
  and then to do the job.
- **notes**: two steps. A fork of the session only writes that list. Then a new
  session gets the job and the list, and never sees the old session.

Both run on all eight jobs, and **roomy** on the last four, so that there are
eight of each. The server, the model and the settings stay as they are.

Expected, out of 8: **roomy** 4, **list** 5, **notes** 5. The model misses small
details when it isn't looking for them, and both ways tell it to look. A gain of
three or more counts as help, one or two as nothing shown. **notes** should
take a little longer than **roomy** and no more than half as long again.

That test stopped after five jobs, before **notes** had done the fifth and with
no gain in sight. The machine is used for the next test instead.

## The same jobs with a model in real use

Written on 2026-12-24, before any answer. The human who runs this swarm has never
got gpt-oss to load, and mostly runs Qwen 3.5 9B, a Qwen mixture of experts, or
GLM 4.7 Flash. So the 9B, at 4 bits, gets the eight jobs in two ways:

- **rules**: a new session with the three rules written out.
- **command**: `sesh-tern` as it is now, given the log as Codex left it.

It runs on llama-server with the model's own chat template, thinking on, and the
settings that its makers give for precise coding: temperature 0.6, top_p 0.95,
top_k 20. The template refuses instructions after the start, so both ways run
with those left out. A job is stopped after 45 minutes.

Expected, out of 8: **rules** 6, **command** 3. The 9B is weaker at code than the
20B, and its template keeps the agent's own words. On this machine it writes
about 4 tokens a second, less than half of what the 20B did, so a job should take
10 to 20 minutes. If **rules** finishes fewer than 4, the model is the limit, and
no way of carrying a session over will help.

## Saying again what was said

Written on 2026-12-24, after the eight jobs above and before any answer to this.
**rules** finished 7 of 8 and **command** 4 of 8. All four failures lost what the
agent had settled, one sentence among pages of printed files. The user's rules
survived but for one.

So one more way was added, which needs no model: **recap** is **command**, with
what the user and the agent said put once more beside the next step, word for
word and without anything that commands printed, up to about 2,000 tokens and the
newest kept. It picks nothing out.

Expected, out of 8: 6. Seven or more counts as help, by the same measure as
before, a gain of three. **The made-up sessions suit this idea**: the agent says
little in them, so everything fits. In long real sessions the oldest part drops
out, and this test can't show how much that costs.

It was stopped after four jobs, when two had failed and seven was out of reach.
