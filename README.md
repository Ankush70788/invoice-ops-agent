# Invoice Ops Agent

An LLM agent reads messy English and Japanese invoices, checks them against an ERP over MCP, and hands structured data to plain-code approval rules. Clean invoices go straight through; anything odd goes to a human. Nothing the model says can pay an invoice.

```mermaid
flowchart LR
  D[Invoice] --> H
  subgraph H[Agent harness: budgets, permissions, checkpoints, traces]
    M[LLM] <--> T[MCP tools: vendor, PO]
  end
  H -- validated JSON --> R{Rules engine, no LLM}
  R -- all checks pass --> A[Approved]
  R -- anything odd --> Q[Human review]
  R -- duplicate --> X[Rejected]
  Q -- corrections --> E[New eval cases]
  E -- regression gate --> H
```

## Run it

```bash
npm install
cp .env.example .env
npm run check                 # types + tests, free and offline
npm run run:one -- case-009   # one invoice, end to end
npm run eval                  # MODEL=scripted only tests the plumbing
```

Then set `MODEL` to a Gemini model and `LLM_API_KEY` to your Gemini key in `.env` for real results (text invoices only, no PDFs yet). To use Claude instead, leave `LLM_BASE_URL` empty and set `ANTHROPIC_API_KEY`.

| Command | What it does |
| --- | --- |
| `npm run eval -- --trials 3` | Agent on the dev split. Add `--baseline` for one shot without tools, `--split holdout` for the final number |
| `npm run gate` | Fails if quality dropped. `-- --update` accepts a new bar |
| `npm run judge`, `npm run kappa` | LLM judge for review notes, and its agreement with your own labels |
| `npm run queue`, `npm run review -- <run> --decision approve --by you` | Human review |
| `npm run audit -- <run>` | Who did what, and when |
| `npm run improve` | Lets a coding agent propose a prompt change in an isolated worktree, behind checks |
| `npm run improve:loop` | Repeats that automatically: the coding agent works in a Docker container with no network, prompts are tested in stages, and a person decides. Needs Docker and a real model |

## Design choices

- **The model extracts, code decides.** Approval must be repeatable and explainable, so `src/rules/decide.ts` is a pure function that re-checks the ERP itself.
- **Least privilege.** Write tools are hidden from the model and refused if it asks for them anyway.
- **Every failure goes to a person.** Crash, budget exceeded, invalid output: all land in the review queue.
- **False approvals are the headline metric.** Accuracy can look good while money leaks.

## Results

Not measured yet. Fill this in from `out/*.json` using a real model.

| | Baseline (one shot, no tools) | Agent |
| --- | --- | --- |
| Model | | |
| Decision accuracy (holdout, 95% CI) | | |
| False approvals (holdout) | | |
| Cost per invoice | | |
| p95 latency | | |

## Limits

- The data is synthetic, with three layouts. Real invoices are messier.
- PDFs are read by the model, but always go to human review, because there is no text layer to verify values against yet.
- The ERP is a JSON file.
