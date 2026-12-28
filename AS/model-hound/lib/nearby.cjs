// The commands for servers on the local network. With a person at the terminal
// they ask. Without one, they print the command that gives the answer.
const readline = require('node:readline/promises');
const { findNearby } = require('./index.cjs');
const { identify } = require('./identify.cjs');
const { addressesOn, answers, neighbours, networks } = require('./network.cjs');
const { forget, mayLook, setLook, trust, trusted } = require('./trust.cjs');
const {
  OPENING_UP,
  describeServer,
  describeTrust,
  howToTrust,
  trustCommand,
} = require('./explain.cjs');

const UNITS = { m: 60e3, h: 3600e3, d: 86400e3 };

function untilFrom(text) {
  const match = /^(\d+)([mhd])$/.exec(text);
  if (!match || !Number(match[1]))
    throw new Error('--for takes a time such as 30m, 8h or 7d');
  return new Date(Date.now() + Number(match[1]) * UNITS[match[2]]);
}

async function asking(use) {
  const lines = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return await use((question) => lines.question(question));
  } finally {
    lines.close();
  }
}

const here = (network) =>
  `${network.range} (${network.name}${network.router ? `, router ${network.router}` : ''})`;

// Settles, once for each network, whether it may be searched.
async function settle({ look, person }) {
  for (const network of await networks()) {
    if (look !== undefined) {
      setLook(network, look);
      continue;
    }
    if (mayLook(network) !== null || !person) continue;
    const reply = await asking((ask) =>
      ask(
        `Look for model servers on ${here(network)}? It knocks on 4 ports of each of ${addressesOn(network).length} addresses, now and later. [y/N] `,
      ),
    );
    setLook(network, /^y/i.test(reply.trim()));
  }
}

async function untrustedNearby({ person }) {
  await settle({ person });
  const { networks: all, servers } = await findNearby();
  return {
    servers: servers.filter((server) => !server.trusted),
    unasked: all.filter((network) => network.look === null),
  };
}

async function lookAround({ look, person, json }) {
  await settle({ look, person });
  const { networks: all, servers } = await findNearby();
  const waiting = servers.filter((server) => !server.trusted);
  if (json) {
    console.log(
      JSON.stringify(
        {
          networks: all.map(({ range, name, look: allowed }) => ({
            range,
            name,
            look: allowed,
          })),
          servers: servers.map(({ network, ...server }) => ({
            ...server,
            network: network.range,
            ...(!server.trusted && {
              to_trust: trustCommand(server),
            }),
          })),
        },
        null,
        2,
      ),
    );
    return servers.length > 0;
  }
  if (!all.length) console.log("This machine isn't on a private network.");
  for (const network of all) {
    if (network.look === null)
      console.log(
        `Didn't look on ${here(network)}, because nobody has said it may. To allow it: model-hound network --look`,
      );
    if (network.look === false)
      console.log(
        `Didn't look on ${here(network)}: it was turned down before. To allow it: model-hound network --look`,
      );
    if (network.look)
      console.log(
        `Looked on ${here(network)} and found ${servers.filter((one) => one.network === network).length}.`,
      );
  }
  servers.forEach((server, index) =>
    console.log(`\n${index + 1}. ${describeServer(server)}`),
  );
  if (!servers.length && all.some((network) => network.look))
    console.log(`\n${OPENING_UP}`);
  if (!waiting.length) return servers.length > 0;
  if (!person) {
    console.log(`\n${howToTrust(waiting[0])}`);
    return true;
  }
  await asking(async (ask) => {
    const chosen =
      servers[
        Number(await ask('\nTrust which one? Number, or Enter for none: ')) - 1
      ];
    if (!chosen) return;
    const time = await ask(
      'For 1) one job, 2) a day, 3) always? Enter for none: ',
    );
    const how = {
      1: { once: true },
      2: { until: untilFrom('1d') },
      3: {},
    }[time.trim()];
    if (how) report(trust(chosen, chosen.network, how));
  });
  return true;
}

function report(entry) {
  console.log(`Trusted: ${describeTrust(entry)}`);
  console.log(
    "What's sent to it isn't encrypted, so others on this network could read it.",
  );
}

async function trustOne(address, { once, always, time }) {
  if ([once, always, Boolean(time)].filter(Boolean).length !== 1)
    throw new Error('Say how long: --once, --for 8h or --always');
  const [host, port] = (address || '').replace(/^http:\/\//, '').split(/[:/]/);
  if (!host || !Number(port))
    throw new Error('Say which server, such as 192.168.1.20:1234');
  const network = (await networks()).find((one) =>
    addressesOn(one).includes(host),
  );
  if (!network)
    throw new Error(
      `${host} isn't on a network that this machine is on now. A server elsewhere can be named each time with --endpoint`,
    );
  await answers(host, Number(port), 10000);
  const server = await identify(`http://${host}:${port}`, {
    timeout: 20000,
    tellLate: true,
  });
  if (server?.late)
    throw new Error(
      `${host}:${port} gave no answer in 20 seconds. Something is there, but it's busy or stuck`,
    );
  if (!server) throw new Error(`No model server answered at ${host}:${port}`);
  const mac = (await neighbours(host)).get(host) || null;
  report(
    trust(
      { ...server, host, port: Number(port), mac },
      network,
      once ? { once } : time ? { until: untilFrom(time) } : {},
    ),
  );
}

function listTrusted({ json }) {
  const all = trusted();
  if (json) return console.log(JSON.stringify(all, null, 2));
  console.log(
    all.length ? all.map(describeTrust).join('\n') : 'No server is trusted.',
  );
}

function forgetOne(address) {
  if (!address)
    throw new Error('Say which server, such as 192.168.1.20:1234, or all');
  const gone = forget(
    (entry) => address === 'all' || address === `${entry.host}:${entry.port}`,
  );
  console.log(gone.length ? `Forgot ${gone.length}.` : "It wasn't trusted.");
}

module.exports = {
  forgetOne,
  listTrusted,
  lookAround,
  trustOne,
  untilFrom,
  untrustedNearby,
};
