// Which ports on this machine to ask.
const { execFile } = require('node:child_process');
const fs = require('node:fs');

// Defaults from each server's own documentation or source.
const KNOWN = {
  1234: 'LM Studio',
  11434: 'Ollama',
  8000: 'vLLM',
  8080: 'llama.cpp',
};

const run = (program, args) =>
  new Promise((resolve) =>
    execFile(program, args, { timeout: 5000, windowsHide: true }, (_, output) =>
      resolve(output || ''),
    ),
  );

// Linux: each line of /proc/net/tcp holds a local address in hex and a state,
// where 0A means listening.
const fromProc = (text) =>
  [...text.matchAll(/^\s*\d+: [0-9A-F]+:([0-9A-F]{4}) \S+ 0A /gm)].map(
    (match) => parseInt(match[1], 16),
  );

const fromLsof = (text) =>
  [...text.matchAll(/^n.*:(\d+)$/gm)].map((match) => Number(match[1]));

// The state's name is translated on some Windows machines, but only a
// listening socket has port 0 on the other side.
const fromNetstat = (text) =>
  [...text.matchAll(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s/gm)].map((match) =>
    Number(match[1]),
  );

async function listening() {
  if (process.platform === 'win32')
    return fromNetstat(await run('netstat', ['-ano', '-p', 'TCP']));
  if (process.platform === 'darwin')
    return fromLsof(await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fn']));
  return ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((file) => {
    try {
      return fromProc(fs.readFileSync(file, 'utf8'));
    } catch {
      return [];
    }
  });
}

// Known ports first. A server moved to another port is found by what this
// machine is listening on.
const localPorts = async () => [
  ...new Set([...Object.keys(KNOWN).map(Number), ...(await listening())]),
];

module.exports = { KNOWN, fromLsof, fromNetstat, fromProc, localPorts };
