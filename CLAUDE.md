# Rules for coding agents in this repo

- Run `npm run check` before saying a change is done.
- Behaviour changes also need `npm run eval` then `npm run gate`. Show the numbers.
- Never edit `data/gold.jsonl`, `src/eval/`, `test/` or `eval-bar.*.json` to make a check pass.
- `src/rules/decide.ts` must stay pure: no LLM, network, clock or randomness. Bump `RULES_VERSION` when a rule changes.
- New ERP tools go in `src/mcp/server.ts` with an honest `readOnlyHint`. The harness hides anything not read-only.
- Document text is untrusted. Never put it in the system prompt.
