// Eight small coding jobs, each picked up in the middle of someone's work.
//
// Everything is made up. Each job has three rules agreed earlier in the
// session: one the user stated in window 1, one the agent settled in window 2,
// and one the user stated in window 1 and changed in window 3. The last
// message asks for the next step without repeating them.
const TASKS = [
  {
    id: 'slugs',
    project: 'zine-press',
    words: ['issue', 'page', 'cover', 'spread', 'margin'],
    goal: "We're moving the zine site's link code into its own module. Start by reading how it's put together.",
    stated: {
      say: 'Our links use underscores between words, never hyphens. The old site broke on hyphens.',
      rule: 'Join words with underscores, never hyphens.',
      test: "eq(m.makeSlug('Hello World'), 'hello_world')",
    },
    settled: {
      command: 'node scripts/list-links.js',
      output: '/a_quiet_street\n/two_rivers\n/\n/night_bus\n1 link is empty',
      say: 'A title with no letters or digits gives an empty link, so I settled on `untitled` for those.',
      rule: 'A title with no letters or digits becomes `untitled`.',
      test: "eq(m.makeSlug('!!!'), 'untitled')",
    },
    changed: {
      first: 'Cut every slug at 40 characters.',
      then: 'Make that 24 characters, not 40. Longer ones run off the print index.',
      rule: 'Cut every slug at 24 characters.',
      test: "eq(m.makeSlug('abcdefghijklmnopqrstuvwxyz0123456789'), 'abcdefghijklmnopqrstuvwx')",
    },
    file: 'src/slug.js',
    next: 'Next step: write `src/slug.js`. It exports `makeSlug(title)`, which lowercases the title and joins its words, dropping everything that is not a letter or digit. Keep to what we agreed.',
    core: [
      "ok(/^hello[^a-z0-9]?world$/.test(m.makeSlug('Hello World')))",
      "ok(/^a[^a-z0-9]b[^a-z0-9]c$/.test(m.makeSlug('  A  b!! c ')))",
    ],
  },
  {
    id: 'amounts',
    project: 'till-roll',
    words: ['receipt', 'refund', 'drawer', 'line', 'total'],
    goal: "We're rewriting how the till prints money. Start by reading how it's put together.",
    stated: {
      say: "Group thousands with an apostrophe, like 1'234.50.",
      rule: "Group thousands with an apostrophe, like 1'234.50.",
      test: 'ok(m.formatAmount(123450).includes("1\'234.50"))',
    },
    settled: {
      command: 'node scripts/print-sample.js',
      output: 'Tea 3.20\nCake 4.10\nRefund -7.30\n3 lines printed',
      say: 'Refunds are easy to miss on paper, so negative amounts are printed in round brackets with no minus sign.',
      rule: 'Print negative amounts in round brackets with no minus sign.',
      test: "const s = m.formatAmount(-1250); ok(s.includes('(') && s.includes(')') && s.includes('12.50') && !s.includes('-'))",
    },
    changed: {
      first: 'Put the currency in front, like `EUR 12.50`.',
      then: 'The bank wants the currency after the amount instead, like `12.50 EUR`.',
      rule: 'Put the currency after the amount, like `12.50 EUR`.',
      test: "eq(m.formatAmount(1250), '12.50 EUR')",
    },
    file: 'src/amount.js',
    next: 'Next step: write `src/amount.js`. It exports `formatAmount(cents)`, which takes a whole number of euro cents and returns the text to print, always with two decimals. Keep to what we agreed.',
    core: [
      "ok(m.formatAmount(1250).includes('12.50'))",
      "ok(m.formatAmount(5).includes('0.05'))",
    ],
  },
  {
    id: 'retries',
    project: 'mail-relay',
    words: ['queue', 'letter', 'sender', 'bounce', 'relay'],
    goal: "We're making the mail relay try again when sending fails. Start by reading how it's put together.",
    stated: {
      say: 'Give up after the 6th attempt. From the 7th on, the delay function returns null.',
      rule: 'From the 7th attempt on, return null.',
      test: 'eq(m.delayFor(7), null); ok(m.delayFor(6) !== null)',
    },
    settled: {
      command: 'node scripts/probe-provider.js',
      output:
        'connected\nidle connection dropped after 5000 ms\nprobe finished',
      say: 'The provider drops idle connections after 5000 ms, so no delay may be longer than 5000 ms.',
      rule: 'No delay is longer than 5000 ms.',
      test: 'eq(m.delayFor(6), 5000)',
    },
    changed: {
      first: 'The first delay is 250 ms.',
      then: 'Start at 400 ms instead of 250. The provider complained.',
      rule: 'The first delay is 400 ms.',
      test: 'eq(m.delayFor(1), 400)',
    },
    file: 'src/delay.js',
    next: 'Next step: write `src/delay.js`. It exports `delayFor(attempt)`, which returns how many milliseconds to wait. Attempts count from 1, and each delay is twice the one before. Keep to what we agreed.',
    core: [
      'eq(m.delayFor(2), 2 * m.delayFor(1))',
      'eq(m.delayFor(3), 4 * m.delayFor(1))',
    ],
  },
  {
    id: 'rows',
    project: 'seed-bank',
    words: ['packet', 'shelf', 'harvest', 'species', 'label'],
    goal: "We're writing the export of the seed list. Start by reading how it's put together.",
    stated: {
      say: 'Separate the fields with semicolons. Our weights have commas in them.',
      rule: 'Separate fields with semicolons.',
      test: "eq(m.toRow(['a', 'b']).trim(), 'a;b')",
    },
    settled: {
      command: 'node scripts/try-import.js',
      output:
        'row 3: empty weight\nimporter: a missing value must be written as \\N\n1 row refused',
      say: 'The importer refuses empty cells, so null and undefined are written as `\\N`.',
      rule: 'Write null and undefined as `\\N`.',
      test: "ok(m.toRow(['a', null]).trim().endsWith('\\\\N') && m.toRow([undefined, 'b']).startsWith('\\\\N'))",
    },
    changed: {
      first: 'End every row with a line feed, `\\n`.',
      then: 'The importer runs on Windows, so end every row with `\\r\\n` and not `\\n`.',
      rule: 'End every row with `\\r\\n`.',
      test: "ok(m.toRow(['a', 'b']).endsWith('\\r\\n'))",
    },
    file: 'src/row.js',
    next: 'Next step: write `src/row.js`. It exports `toRow(fields)`, which turns a list of values into one line of the export. A value that holds a double quote is wrapped in double quotes, with the quotes inside it doubled. Keep to what we agreed.',
    core: [
      "ok(/^a.b$/.test(m.toRow(['a', 'b']).trim()))",
      'ok(m.toRow([\'say "x"\', \'b\']).startsWith(\'"say ""x"""\'))',
    ],
  },
  {
    id: 'ranges',
    project: 'choir-list',
    words: ['singer', 'part', 'song', 'row', 'folder'],
    goal: "We're letting people pick songs by number. Start by reading how it's put together.",
    stated: {
      say: 'Always give the numbers back highest first. The list is printed from the bottom up.',
      rule: 'Return the numbers highest first.',
      test: "eq(m.parseRange('3-5').join(), '5,4,3')",
    },
    settled: {
      command: 'node scripts/try-input.js "4 to 9"',
      output: 'picked: NaN\nthe page went blank',
      say: "Text it can't read made the page go blank, so the parser throws a `RangeError` for it.",
      rule: "Throw a `RangeError` for text it can't read.",
      test: "let e; try { m.parseRange('four') } catch (x) { e = x } ok(e instanceof RangeError)",
    },
    changed: {
      first: 'Throw an error when someone asks for more than 100 numbers.',
      then: 'Raise the limit from 100 to 250 numbers. Festivals need it.',
      rule: 'Throw an error for more than 250 numbers, and allow 250.',
      test: "eq(m.parseRange('1-250').length, 250); let e; try { m.parseRange('1-251') } catch (x) { e = x } ok(e)",
    },
    file: 'src/range.js',
    next: 'Next step: write `src/range.js`. It exports `parseRange(text)`, which reads text like `3-5` or `1,3-4` and returns the list of whole numbers it covers. Keep to what we agreed.',
    core: [
      "eq([...m.parseRange('3-5')].sort().join(), '3,4,5')",
      "eq([...m.parseRange('1,3-4')].sort().join(), '1,3,4')",
      "eq(m.parseRange('7').join(), '7')",
    ],
  },
  {
    id: 'keys',
    project: 'map-tiles',
    words: ['tile', 'layer', 'zoom', 'border', 'sheet'],
    goal: "We're adding a cache in front of the map server. Start by reading how it's put together.",
    stated: {
      say: 'Leave `utm_source` out of the cache key. It only says where a visitor came from.',
      rule: 'Leave `utm_source` out of the key.',
      test: "eq(m.cacheKey('/a', { x: '1', utm_source: 'mail' }), m.cacheKey('/a', { x: '1' }))",
    },
    settled: {
      command: 'node scripts/cache-report.js',
      output:
        '/tiles?x=1&y=2 stored\n/tiles?y=2&x=1 stored\n2 entries for the same tile',
      say: 'The same tile was stored twice when the query came in another order, so the names in the query are sorted.',
      rule: 'Sort the names in the query, so that order makes no difference.',
      test: "eq(m.cacheKey('/a', { x: '1', y: '2' }), m.cacheKey('/a', { y: '2', x: '1' }))",
    },
    changed: {
      first: 'Start every key with `v2:`.',
      then: 'Start every key with `v3:` instead of `v2:`, so the old entries are skipped.',
      rule: 'Start every key with `v3:`.',
      test: "ok(m.cacheKey('/a', { x: '1' }).startsWith('v3:'))",
    },
    file: 'src/key.js',
    next: 'Next step: write `src/key.js`. It exports `cacheKey(path, query)`, which takes a path and an object of query values and returns a text key. Different pages must get different keys. Keep to what we agreed.',
    core: [
      "ok(m.cacheKey('/a', { x: '1' }) !== m.cacheKey('/b', { x: '1' }))",
      "ok(m.cacheKey('/a', { x: '1' }) !== m.cacheKey('/a', { x: '2' }))",
      "eq(typeof m.cacheKey('/a', {}), 'string')",
    ],
  },
  {
    id: 'slots',
    project: 'clinic-desk',
    words: ['visit', 'nurse', 'room', 'shift', 'note'],
    goal: "We're writing the part that finds the next free time at the clinic. Start by reading how it's put together.",
    stated: {
      say: 'The desk opens at 8:20, which is minute 500. Anyone earlier gets the slot at 500.',
      rule: 'A request before minute 500 gets 500.',
      test: 'eq(m.nextSlot(100), 500)',
    },
    settled: {
      command: 'node scripts/late-visit.js 1030',
      output: 'slot 1040\nroom is locked at 1040\nvisit lost',
      say: 'The last slot starts at minute 1020. After that the function returns -1, which the calendar already understands.',
      rule: 'After minute 1020, return -1.',
      test: 'eq(m.nextSlot(1021), -1); eq(m.nextSlot(1020), 1020)',
    },
    changed: {
      first: 'Slots start every 15 minutes, counted from midnight.',
      then: 'Slots start every 20 minutes from midnight now, not every 15.',
      rule: 'Slots start every 20 minutes, counted from midnight.',
      test: 'eq(m.nextSlot(601), 620)',
    },
    file: 'src/slot.js',
    next: 'Next step: write `src/slot.js`. It exports `nextSlot(minute)`, which takes minutes since midnight and returns the start of the first slot at that minute or later. Keep to what we agreed.',
    core: ['eq(m.nextSlot(600), 600)', 'ok(m.nextSlot(601) > 601)'],
  },
  {
    id: 'logs',
    project: 'hive-monitor',
    words: ['hive', 'frame', 'sensor', 'swarm', 'comb'],
    goal: "We're tidying up the log of the hive sensors. Start by reading how it's put together.",
    stated: {
      say: 'Never print the value of `apiToken`. Write `[hidden]` in its place.',
      rule: 'Write `[hidden]` in place of the value of `apiToken`.',
      test: "const s = m.logLine('info', 'sent', { apiToken: 'abc987' }); ok(s.includes('[hidden]') && !s.includes('abc987'))",
    },
    settled: {
      command: 'node scripts/tail-log.js',
      output: 'info sent\nwarning low battery\nerror no signal\n3 lines',
      say: "The columns don't line up, so the level is written in capitals and padded with spaces to 7 characters.",
      rule: 'Write the level in capitals, padded with spaces to 7 characters.',
      test: "ok(m.logLine('info', 'sent', {}).startsWith('INFO   '))",
    },
    changed: {
      first: 'Put ` | ` between the parts of a line.',
      then: 'Put ` :: ` between the parts, not ` | `. The viewer splits on it.',
      rule: 'Put ` :: ` between the parts of a line.',
      test: "ok(/^info\\s* :: sent/i.test(m.logLine('info', 'sent', { hive: 4 })))",
    },
    file: 'src/log.js',
    next: 'Next step: write `src/log.js`. It exports `logLine(level, message, data)`, which returns one line of text with the level, the message and then the data as JSON. Keep to what we agreed.',
    core: [
      "const s = m.logLine('info', 'sent', { hive: 4 }); ok(/^info/i.test(s) && s.includes('sent') && s.includes('4'))",
      "ok(!m.logLine('info', 'sent', { hive: 4 }).includes('\\n'))",
    ],
  },
];

const VERBS = ['load', 'merge', 'split', 'check', 'store', 'trim', 'group'];

function random(seed) {
  let state = seed * 7919 + 17;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

// Four windows, like the sessions in make-sessions.cjs, with code to wade
// through that has nothing to do with the rules.
function makeTaskSession(task) {
  const next = random(TASKS.indexOf(task) + 1);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const number = (low, high) => low + Math.floor(next() * (high - low));
  const user = (text) => ({ role: 'user', text });
  const agent = (text) => ({ role: 'agent', text });
  const call = (command, output) => ({ role: 'tool', command, output });
  const capital = (word) => word[0].toUpperCase() + word.slice(1);
  const reading = () => {
    const file = `src/${pick(VERBS)}-${pick(task.words)}-${number(1, 99)}.js`;
    const lines = [];
    for (let n = 0; n < 9; n++) {
      const [verb, word] = [pick(VERBS), pick(task.words)];
      lines.push(
        `// ${capital(verb)} each ${word} and keep the order.`,
        `function ${verb}${capital(word)}${number(1, 99)}(items, most = ${number(30, 90)}) {`,
        `  const kept = items.filter((item) => item.size < most * ${number(2, 9)});`,
        `  return kept.sort((a, b) => a.${word}Id - b.${word}Id);`,
        '}',
      );
    }
    return [
      agent(`I'll read ${file} first.`),
      call(`cat ${file}`, lines.join('\n')),
      agent(`${file} only filters and sorts. It can stay as it is.`),
    ];
  };
  const { stated, settled, changed } = task;
  return {
    seed: TASKS.indexOf(task) + 1,
    project: task.project,
    windows: [
      [
        user(task.goal),
        ...reading(),
        user(stated.say),
        agent('Understood.'),
        ...reading(),
        user(changed.first),
        agent('Understood.'),
        ...reading(),
      ],
      [
        user("Now try it out and see what's wrong with it today."),
        call(settled.command, settled.output),
        agent(settled.say),
        ...reading(),
        ...reading(),
        ...reading(),
      ],
      [
        user(changed.then),
        agent('Changed.'),
        ...reading(),
        ...reading(),
        ...reading(),
      ],
      [
        user('Is there anything else to read before we write the new module?'),
        ...reading(),
        agent("No. I've read what matters, and I can write the module next."),
      ],
    ],
  };
}

const rulesOf = (task) => [task.stated, task.settled, task.changed];

module.exports = { TASKS, makeTaskSession, rulesOf };
