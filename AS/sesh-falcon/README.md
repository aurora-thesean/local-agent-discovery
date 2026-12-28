# 🦅 sesh-falcon

Launch a session with every required parameter explicit, across both Claude
Code and Codex. What the session's own log settles is read from it and printed.
What it can't settle has to be said.

## The problem

An agent launch that omits the wrong parameter doesn't fail loudly — it
fails quietly, hours later, in a way that looks like the agent stopped
working rather than like a launch mistake:

- **No permission-bypass flag:** the agent stalls at the first permission
  prompt and does no further work until a human happens to notice. Real
  incident: an agent burned real session time stuck on a single `npm list`
  approval prompt.
- **No explicit model on Claude Code:** if the harness's own default model
  has a smaller context window than the session actually being resumed (a
  200k-context default resuming a session built on a 1M-context model), the
  very first turn can trigger a compaction the smaller model can't complete
  cleanly — stalling the session on its first action.
- **No explicit model on Codex:** resuming with a *different* model than
  the one currently active for that thread in the GUI can silently fork the
  thread. Messages sent into that CLI fork never appear in the GUI the user
  is actually watching, and never reach that thread's own next compaction
  summary — silent data loss, not a cosmetic mismatch.

## Install

```bash
npm install -g .          # from inside this folder
```

## Use

```bash
sesh-falcon --preflight --config <expected-components.json>

sesh-falcon (--skip-permissions | --no-skip-permissions) \
            [--session <id-or-path>] [--model <model>] [--cwd <folder>] \
            [--harness claude-code|codex] [--dry-run] [--json]
```

`--preflight` is a separate offline route. It reads only the configured local
paths, digests, and optional cached Git provenance, emits one JSON diagnostic,
and returns before loading the session-launch API or invoking a launch process.
Git provenance is explicitly `UNKNOWN` rather than spawning Git. It does not
claim remote freshness. `MATCH` exits 0, other comparison states
exit 1, and configuration/read errors exit 2.

Without `--session` it takes the newest session from this folder. The folder and
the harness come from the session's log.

- **`--model` on Codex** defaults to the model that the session last used. That
  is the one that doesn't fork the thread.
- **`--model` on Claude Code** has no default. The log names the model but not
  how large its context window was, so the second failure above can't be ruled
  out from it.
- **The permission mode** has no default anywhere. How much an agent may do is
  for the caller to decide, not for a launcher.

## What it actually does

Polymorphic design in `lib/session-launch.js`, mirroring `SessionDiscovery`,
`boundary-reconstruction.js`, and `session-delivery.js`: one abstract
`SessionLauncher` concept, one concrete class per harness, each validating
its own required parameters and building the exact command with real,
verified flags:

- **`ClaudeSessionLauncher`**: `claude --resume "<sessionRef>" --model <model> [--dangerously-skip-permissions]`
- **`CodexSessionLauncher`**: `codex resume <sessionRef> --model <model> --cd "<cwd>" [--dangerously-bypass-approvals-and-sandbox]`
  (flags verified directly against real `codex resume --help` output, not assumed)

## License

MIT
