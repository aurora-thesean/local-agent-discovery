# What was expected, written before any model ran

Written by the AI agent that built this benchmark, on 2026-12-23, before the
first answer was collected. The results are in [RESULTS.md](RESULTS.md).

1. **flat** gets the two questions about the last window and usually the
   release tag, and misses what was said in windows 1 and 2.
2. **encrypted** adds what the user said (the frozen file, the current port),
   because Codex keeps user messages word for word. It still misses the error
   code and the retry limit, which only the agent and a tool stated.
3. **rebuilt** recovers some of those two. A small model writing the summary
   will drop or garble others.
4. **readable** does at least as well as **rebuilt**.
5. **whole** reads three times as much. It should know everything, but a small
   model may still give the old port.

## Added later

Written on 2026-12-23 after seeing the first model's answers for six sessions,
but before any answer of this kind.

6. **by size** throws the compactions away and has the same model summarise
   pieces cut by length. It should come close to **rebuilt**, because most of
   what **rebuilt** gains comes from summarising at all. If it scores the same,
   knowing the real boundaries didn't matter in this test.
