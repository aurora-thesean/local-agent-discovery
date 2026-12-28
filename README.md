# local-agent-discovery

Command-line tools for the session files that coding agents leave on your own
machine, and for the models that run on it. They read what Claude Code, Codex
and VS Code Copilot Chat already wrote to disk. Finding sessions is read-only and uploads nothing.

One step does go online. After `sesh-stork` delivers a session, it starts
`claude` on that session to check that it opens. That sends the session to your
model provider and uses your quota. Add `--no-verify` to skip the check.

## Try it

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install -g github:TOOLS-OF/local-agent-discovery
cd your-project
sesh-hound
```

`sesh-hound` lists every session that was started from that folder, whichever
agent it came from:

```text
🐕 sesh-hound sniffing: /tmp/demo/shop

  [claude-code] 11111111-1111-4111-8111-111111111111 — "fix-the-cart"  (last active: 2026-12-23T12:00:00.000Z)
      cwd:  /tmp/demo/shop
      file: /tmp/demo/home/.claude/projects/-tmp-demo-shop/11111111-1111-4111-8111-111111111111.jsonl
  [codex] 22222222-2222-4222-8222-222222222222  (last active: 2026-12-22T12:00:00.000Z)
      cwd:  /tmp/demo/shop
      file: /tmp/demo/home/.codex/sessions/2026/12/22/rollout-2026-12-22T12-00-00-22222222-2222-4222-8222-222222222222.jsonl

2 sessions found.
```

That is real output from two made-up sessions.

`model-hound` does the same for the open models you run. It finds LM Studio,
Ollama, llama.cpp and vLLM without being told where they are, and picks a model
that suits the job. With your say-so, it finds them on other computers on your
network as well. [How it picks](AS/model-hound/README.md).

`sesh-tern` brings the two together. It takes your last Codex session from this
folder and starts Codex's own fork of it on an open model that you run
yourself. [What it does, and how well it works](AS/sesh-tern/README.md).

The same install also provides `sesh-stork`. To remove all four, run
`npm uninstall -g local-agent-discovery`.

## All the tools

Each implementation lives below `AS/<tool-name>/`. Discovery commands remain
read-only; delivery, reconstruction, and launch tools document their own roles
and side effects in their respective directories. The conceptual procedure
belongs in
[SKILL-OF/local-agent-discovery](https://github.com/SKILL-OF/local-agent-discovery).

`sesh-falcon` and the `activate` step of `sesh-beaver` also start an agent, so
they go online too.

`sesh-tern` starts Codex too, but on the model server that you run. The session's
text goes to that server and nowhere else.

| Tool | What it does | Install |
|---|---|---|
| [sesh-hound](AS/sesh-hound/README.md) | Finds the sessions started from a folder | Command above |
| [model-hound](AS/model-hound/README.md) | Finds running model servers and picks a model for the job | Command above |
| [sesh-tern](AS/sesh-tern/README.md) | Carries a Codex session on, on an open model that you run | Command above |
| [sesh-stork](AS/sesh-stork/README.md) | Puts a session file where Claude Code looks for it, then starts it there as a check, unless you add `--no-verify` | Command above |
| [sesh-falcon](AS/sesh-falcon/README.md) | Launches a session with every setting stated | From a clone |
| [sesh-bee](AS/sesh-bee/README.md) | Turns a Claude Code session into readable Markdown | From a clone |

The transfer-preparation tools compose focused responsibilities:

| Tool | Current role |
|---|---|
| [sesh-bloodhound](AS/sesh-bloodhound/README.md) | Bounded recorded file/tool provenance, turn/chamber links and coverage gaps |
| [sesh-nautilus](AS/sesh-nautilus/README.md) | History inspection, native Codex candidate projection, legacy boundary reconstruction |
| [agent-relocator](AS/agent-relocator/README.md) | Evidence selection, bounded folder previews and ambient-policy handoff |
| [sesh-beaver](AS/sesh-beaver/README.md) | Filesystem realization contract; general executor pending |
| [fleet-preflight](AS/fleet-preflight/README.md) | Read-only installed path, digest and cached Git-provenance comparison |

The deterministic preparation commands do not import or launch agents. See the
[workflow guide](docs/transfer-model/PREPARATION_WORKFLOW.md) for supported
operations and gaps, and [CONTRIBUTING.md](CONTRIBUTING.md) for isolated package
validation, review and promotion policy.

`sesh-bloodhound`, `agent-relocator` and the `inspect`, `plan` and `project`
commands of `sesh-nautilus` need the `@tools-of/sesh-evidence` package from
this repository. It isn't on npm yet, so installing one of their folders alone
leaves them unable to start. [CONTRIBUTING.md](CONTRIBUTING.md) shows how to
pack them together.

## License

[MIT](LICENSE)
