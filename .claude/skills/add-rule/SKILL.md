---
name: add-rule
description: Add or change an invoice approval rule. Use when a new reason to send an invoice to review or to reject it is needed.
---
1. Add a scenario with its hand-chosen decision to `SCENARIOS` in `src/data.ts`, and make `build()` plant the problem.
2. Run `npm run data`, then `npm test`. The rules test should now FAIL. If it passes, the scenario tests nothing new.
3. Add the rule to `src/rules/decide.ts` with a clear reason code. Bump `RULES_VERSION`.
4. Run `npm run check`, `npm run eval`, `npm run gate`. Report the before and after numbers.
