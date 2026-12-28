#!/usr/bin/env node
// sesh-stork — delivers a finished session file into a target harness's
// storage convention for a chosen folder, and verifies it actually boots.
//
// Deliberately indifferent to how much history is in the payload: a
// zero-chamber fresh session and a full N-chamber lineage go through the
// same procedure. Content shape (how many compaction chambers survive) is
// decided upstream by tools like sesh-nautilus/sesh-vulture; sesh-stork's
// only job is "place it correctly, confirm it's alive."
const fs = require('fs');
const path = require('path');
const { readSessionFacts } = require('../lib/session-facts.js');
const { createSessionDelivery, resolveProjectFolder } = require('../lib/session-delivery.js');

function parseArgs(argv) {
  const args = { verify: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--session') args.session = argv[++i];
    else if (a === '--cwd') args.cwd = argv[++i];
    else if (a === '--session-id') args.sessionId = argv[++i];
    else if (a === '--to-harness') args.toHarness = argv[++i];
    else if (a === '--no-verify') args.verify = false;
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (!a.startsWith('-') && !args.session) args.session = a;
  }
  return args;
}

function printHelp() {
  console.log(`sesh-stork — deliver a session file into a target harness's home, verify it boots

Usage:
  sesh-stork <session file> [--cwd <destination-folder>] [--session-id <id>]
             [--to-harness <name>] [--no-verify] [--json]

  <session file> The finished session .jsonl to deliver (0 to N compaction chambers - stork doesn't care).
                 --session <file> is the same
  --cwd          The folder this session should live in (destination storage is derived from this).
                 Default: the folder the file names, or the current one if that isn't on this machine
  --session-id   The session id. Default: the one in the file
  --to-harness   Target harness. Default: the one that the file is written for
  --no-verify    Skip the boot check (deliver only)
  --json         Print machine-readable result

Currently supported: --to-harness claude-code
(polymorphic by design — add a SessionDelivery in lib/session-delivery.js for additional harnesses.)`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.session) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }

  const session = path.resolve(args.session);
  const facts = readSessionFacts(session);
  const sessionId = args.sessionId || facts.sessionId;
  if (!sessionId) throw new Error(`${session} names no session id. Give one with --session-id`);
  if (facts.sessionId && facts.sessionId !== sessionId)
    throw new Error(`--session-id is ${sessionId}, but the file says ${facts.sessionId}`);
  const cwd = resolveProjectFolder(
    args.cwd || (facts.cwd && fs.existsSync(facts.cwd) ? facts.cwd : '.'),
  );
  const toHarness = args.toHarness || facts.harness || 'claude-code';

  const delivery = createSessionDelivery(toHarness);
  const destFile = await delivery.deliver(session, cwd, sessionId);

  let bootResult = null;
  if (args.verify) {
    bootResult = await delivery.verifyBoot(destFile, cwd);
  }

  if (args.json) {
    console.log(JSON.stringify({ destFile, sessionId, cwd, bootResult }));
  } else {
    console.log(`🕊️  sesh-stork: delivered to ${destFile}`);
    console.log(`   session ${sessionId}, for ${cwd}`);
    if (bootResult) {
      console.log(bootResult.ok ? '   ✅ boot check passed' : `   ❌ boot check FAILED: ${bootResult.raw || bootResult.error}`);
    }
  }

  if (args.verify && bootResult && !bootResult.ok) process.exit(1);
}

main().catch(e => { console.error('sesh-stork error:', e.message); process.exit(1); });
