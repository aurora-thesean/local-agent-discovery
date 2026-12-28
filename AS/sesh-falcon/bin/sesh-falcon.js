#!/usr/bin/env node
// sesh-falcon — builds and executes a session launch command with every
// required parameter explicit. What the session's own log settles is read
// from it and printed. What the log can't settle has to be said: a falcon
// released without its jesses handled correctly doesn't fly true, and a
// session launched without an explicit model/cwd/permission-mode doesn't
// either - it stalls on the first prompt, or the first compaction, with no
// one watching.
const fs = require('node:fs');
const path = require('node:path');

function parseArgs(argv) {
  const args = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--session') args.sessionRef = argv[++i];
    else if (a === '--cwd') args.cwd = argv[++i];
    else if (a === '--model') args.model = argv[++i];
    else if (a === '--skip-permissions') args.skipPermissions = true;
    else if (a === '--no-skip-permissions') args.skipPermissions = false;
    else if (a === '--harness') args.harness = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--json') args.json = true;
    else if (a === '--preflight') args.preflight = true;
    else if (a === '--config') args.config = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function printHelp() {
  console.log(`sesh-falcon — launch a session with every required parameter enforced explicitly

Usage:
  sesh-falcon --preflight --config <config.json>

  sesh-falcon [--session <id-or-path>] [--model <model>] (--skip-permissions | --no-skip-permissions)
              [--cwd <folder>] [--harness claude-code|codex] [--dry-run] [--json]

  --preflight           Offline comparison only; never discovers or launches a session
  --config              Expected paths/digests/provenance JSON for --preflight
  --session             Session id or transcript path to resume (default: the newest from this folder)
  --cwd                 Working directory for the launched session (default: the session's own)
  --model               Model to run at. Default for Codex: the one the session last used.
                         Required for Claude Code, whose log doesn't say which context
                         window the model had
  --skip-permissions    Launch with permission prompts bypassed (required: choose this or --no-skip-permissions)
  --no-skip-permissions Launch with normal permission prompting
  --harness             Target harness (default: the one that wrote the session)
  --dry-run             Print the command that would run, don't execute it
  --json                Print machine-readable output

There is deliberately no default for the permission-mode flags, nor for
--model on Claude Code. Omitting them is an error, not a fallback, because the
failure modes they prevent (a session stalled on an unhandled permission
prompt, a stalled compaction on a model with a smaller window)
are worse than forcing the caller to decide.`);
}

// What the session's own log says, for whatever wasn't named.
function readFacts(args, runtime) {
  const loadFacts = runtime.loadFacts || (() => require('../../../lib/session-facts.js'));
  const { findSession, readSessionFacts } = loadFacts();
  const harnesses = args.harness ? [args.harness === 'claude' ? 'claude-code' : args.harness] : undefined;
  const found = findSession(args.sessionRef, args.cwd || process.cwd(), harnesses);
  if (!found) {
    if (args.sessionRef) return {};
    throw new Error(`No session from ${args.cwd || process.cwd()}. Name one with --session`);
  }
  return readSessionFacts(found.file, { model: true });
}

async function main(argv = process.argv.slice(2), runtime = {}) {
  const args = parseArgs(argv);
  const stdout = runtime.stdout || ((line) => console.log(line));
  const stderr = runtime.stderr || ((line) => console.error(line));
  if (args.help) { printHelp(); return 0; }

  if (args.preflight) {
    if (!args.config) {
      stderr(JSON.stringify({ schemaVersion: 'tools-of.fleet-preflight.cli-error.v1', status: 'UNKNOWN', reason: '--config is required with --preflight', commandExecuted: false, mutationPerformed: false }));
      return 2;
    }
    try {
      const configPath = path.resolve(args.config);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const loadPreflight = runtime.loadPreflight || (() => require('../../fleet-preflight/lib/check.cjs'));
      const result = loadPreflight().checkConfig(config, { baseDir: path.dirname(configPath) });
      stdout(JSON.stringify({ mode: 'preflight', ...result }));
      return result.status === 'MATCH' ? 0 : 1;
    } catch (e) {
      stderr(JSON.stringify({ schemaVersion: 'tools-of.fleet-preflight.cli-error.v1', status: 'UNKNOWN', reason: e.message, commandExecuted: false, mutationPerformed: false }));
      return 2;
    }
  }

  let launcher, built;
  try {
    const loadLauncher = runtime.loadLauncher || (() => require('../../../lib/session-launch.js'));
    const { createSessionLauncher } = loadLauncher();
    if (args.harness) createSessionLauncher(args.harness);
    const facts = readFacts(args, runtime);
    const harness = args.harness || facts.harness || 'claude-code';
    launcher = createSessionLauncher(harness);
    // Resuming a Codex thread with another model than its own can fork it, so
    // its own is the safe one. Claude Code's log names the model but not
    // whether it had the long context window, so there it has to be said.
    const model = args.model || (launcher.harness === 'codex' ? facts.model : undefined);
    built = launcher.buildLaunchCommand({
      // Codex resumes by id only. Claude Code finds a copied-in log by its path.
      sessionRef: launcher.harness === 'codex'
        ? facts.sessionId || args.sessionRef
        : args.sessionRef || facts.file,
      cwd: args.cwd || facts.cwd,
      model,
      skipPermissions: args.skipPermissions,
    });
  } catch (e) {
    console.error('sesh-falcon error:', e.message);
    console.error('sesh-falcon --help has the options.');
    return 1;
  }

  if (args.dryRun || args.json) {
    const out = { harness: launcher.harness, ...built };
    if (args.json) { console.log(JSON.stringify(out)); }
    else { console.log(`🦅 sesh-falcon would run:\n  cwd: ${built.cwd}\n  command: ${built.command}`); }
    if (args.dryRun) return 0;
  }

  if (!args.json) stderr(`sesh-falcon: ${built.command}  (in ${built.cwd})`);
  const execSync = runtime.execSync || require('child_process').execSync;
  execSync(built.command, { cwd: built.cwd, stdio: 'inherit' });
  return 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }).catch(e => { console.error('sesh-falcon error:', e.message); process.exitCode = 1; });
}

module.exports = { main, parseArgs };
