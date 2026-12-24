#!/usr/bin/env node
// sesh-nautilus — imposes chamber structure (compaction/context boundaries)
// onto a session that lost them during cross-harness conversion.
//
// Session converters (e.g. transession) translate message content between
// harnesses but typically drop harness-native compaction/context-reset
// events, since the target format's equivalent has no source data to map
// from. The result is a single undifferentiated session that can blow past
// request-size or token limits the first time the target harness tries to
// compact it. sesh-nautilus restores the missing structure by extracting
// the source harness's real boundary events and re-inserting them at the
// correct point (by timestamp) in the target harness's converted file.
if (['inspect', 'plan', 'project'].includes(process.argv[2])) {
  require('./history-operations.cjs').main(process.argv.slice(2)).catch(e => { console.error('sesh-nautilus:', e.message); process.exitCode = 1; });
} else {
const path = require('path');
const {
  createBoundaryExtractor,
  createBoundaryInserter,
} = require('../lib/boundary-reconstruction.cjs');
const { findSource, freeName, harnessOf } = require('../lib/find-files.cjs');

function parseArgs(argv) {
  const args = { files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--source') args.source = argv[++i];
    else if (a === '--target') args.target = argv[++i];
    else if (a === '--output') args.output = argv[++i];
    else if (a === '--from-harness') args.fromHarness = argv[++i];
    else if (a === '--to-harness') args.toHarness = argv[++i];
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (!a.startsWith('-')) args.files.push(a);
  }
  return args;
}

function printHelp() {
  console.log(`sesh-nautilus — reconstruct dropped compaction boundaries after session conversion

Usage:
  sesh-nautilus inspect|plan|project --help
  sesh-nautilus <converted-session-file> [<original-session-file>]
                [--output <file>] [--from-harness codex] [--to-harness claude-code] [--json]

  Name the converted file, and the original too if you have it at hand. Either
  order works, since each says which harness it's from.

  --target        The session file already converted into the TARGET harness's format
  --source        Session file in the ORIGINAL harness (boundaries are extracted from here).
                  Default: the Codex session on this machine with the same moments in it
  --output        Where to write the target file with boundaries inserted.
                  Default: next to the converted file, as <name>.chambered.jsonl
  --from-harness  Source harness (default: what the original is)
  --to-harness    Target harness (default: what the converted file is)
  --json          Print machine-readable result instead of a summary line
  --help          Show this help

Currently supported: --from-harness codex --to-harness claude-code
(polymorphic by design — add a BoundaryExtractor/BoundaryInserter in
lib/boundary-reconstruction.js for additional harnesses.)`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.target && !args.files.length)) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }
  // Files without a flag in front say themselves which one they are.
  for (const file of args.files) {
    const side = harnessOf(file) === (args.fromHarness || 'codex') ? 'source' : 'target';
    if (args[side]) throw new Error(`${file} and ${args[side]} are both the ${side}`);
    args[side] = file;
  }
  if (!args.target) throw new Error('Name the converted session file too');
  args.fromHarness ||= args.source ? harnessOf(args.source) || 'codex' : 'codex';
  args.toHarness ||= harnessOf(args.target) || 'claude-code';
  if (!args.source) {
    args.source = findSource(args.target);
    if (!args.json) console.log(`   original: ${args.source}`);
  }
  args.output ||= freeName(args.target);

  const resolvedOutput = path.resolve(args.output);
  const resolvedTarget = path.resolve(args.target);
  const resolvedSource = path.resolve(args.source);
  if (resolvedOutput === resolvedTarget || resolvedOutput === resolvedSource) {
    console.error(
      'sesh-nautilus error: --output must not be the same path as --target or --source.\n' +
      'Reading and writing the same file as a stream truncates it before the read completes.\n' +
      'Write to a different path, then move/rename it into place afterward if needed.'
    );
    process.exit(1);
  }

  const extractor = createBoundaryExtractor(args.fromHarness);
  const inserter = createBoundaryInserter(args.toHarness);

  const boundaries = await extractor.extractBoundaries(path.resolve(args.source));
  const result = await inserter.insertBoundaries(
    path.resolve(args.target),
    boundaries,
    path.resolve(args.output)
  );

  if (args.json) {
    console.log(JSON.stringify({ ...result, output: args.output }));
  } else {
    console.log(`🐚 sesh-nautilus: ${result.insertedCount}/${result.totalBoundaries} chamber boundaries reconstructed`);
    console.log(`   ${result.totalLines} lines processed, output written to ${args.output}`);
  }
}

main().catch(e => { console.error('sesh-nautilus error:', e.message); process.exit(1); });

}
