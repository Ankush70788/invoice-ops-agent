# Invoice Ops Agent

[![ci](https://github.com/Ankush70788/invoice-ops-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/Ankush70788/invoice-ops-agent/actions/workflows/ci.yml)

An AI agent that reads messy English and Japanese invoices and checks them against a company's records. The model only extracts data. Plain TypeScript rules decide whether an invoice is approved, rejected or sent to a person, so nothing the model says can pay an invoice.

**On 72 synthetic test invoices with `gemini-3.5-flash-lite`:** every decision was correct, and none of the 54 invoices that should have been stopped was approved. See [Results](#results) for what this does and does not show.

## How it works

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
  Q -- corrections --> E[Candidate eval cases]
```

1. The agent reads the invoice and looks up the vendor and purchase order (PO) in a fake ERP, the company's record system, through MCP tools.
2. It submits structured data, which is checked against a schema.
3. [`decide.ts`](src/rules/decide.ts) looks everything up again itself and makes the decision, with reasons.

| Decision | When |
| --- | --- |
| Reject | This vendor's invoice number has already been paid |
| Human review | Unknown vendor, changed bank account, wrong arithmetic, total over JPY 1,000,000, a missing, closed, mismatched or ambiguous PO, a value that is not in the invoice text, instructions aimed at an AI, or any agent failure |
| Approve | Every check passes |

## Quick start

You need Node 22.13 or newer. This part is free, offline and needs no API key:

```bash
git clone https://github.com/Ankush70788/invoice-ops-agent.git
cd invoice-ops-agent
npm install
cp .env.example .env
npm run check                 # types + tests
npm run run:one -- case-009   # one invoice, end to end
```

The default `MODEL=scripted` is a stand-in that only tests the plumbing. For real results, edit `.env`:

| Provider | Settings |
| --- | --- |
| Gemini | `MODEL=gemini-3.5-flash-lite` and `LLM_API_KEY`. Keep the `LLM_BASE_URL` from the example. Text invoices only |
| Claude | `MODEL` set to a Claude model and `ANTHROPIC_API_KEY`. Leave `LLM_BASE_URL` empty |

On a rate-limited plan, set `MAX_RPM` to your requests per minute. Each invoice takes several requests, so a full eval can also use up a daily quota.

## Commands

| Command | What it does |
| --- | --- |
| `npm run run:one -- <case-id or file>` | Processes one invoice |
| `npm run queue` | Lists invoices waiting for a person |
| `npm run review -- <run> --decision approve --by you` | Records a human decision. `--set po_number=PO-50003` corrects a field |
| `npm run audit -- <run>` | Shows who did what, and when |
| `npm run eval` | Tests the agent on the dev cases. Options: `--trials 3`, `--split holdout`, or `--baseline` for one shot without tools |
| `npm run gate` | Fails if quality dropped since the saved baseline. `-- --update` accepts a new one |
| `npm run judge`, `npm run kappa` | An LLM grades the review notes, then its agreement with your own labels is measured |
| `npm run improve:loop` | Searches for a better prompt (see below) |
| `npm run improve` | Older, single-attempt version that runs a coding agent in a git worktree, without Docker. Set `CODER_CMD` first, see [`improve.ts`](src/harness/improve.ts) |

## Results

Measured with `gemini-3.5-flash-lite` on the 72 dev cases, one run each:

| Metric | Result |
| --- | --- |
| Correct decisions | 72 / 72 (95% CI: 94.9% to 100%) |
| False approvals | 0 / 54 |
| Good invoices approved without a person | 18 / 18 |
| Correct fields | 564 / 576 (97.9%); all 12 errors are PO numbers |
| Model cost per invoice | about $0.0015 |

Two PO rules matter here. Without them, 9 of the 54 (16.7%) would have been wrongly approved. One catches an agent that swaps the printed PO for a better-looking one. The other catches an invoice that fits several open POs equally well.

These rules were written with the dev cases in view, and the 24 holdout cases have not been run yet. With 54 cases, zero false approvals still leaves room for a true rate of up to about 7%.

The saved baseline is [`eval-bar.gemini-3.5-flash-lite.json`](eval-bar.gemini-3.5-flash-lite.json). Its latency figures include waiting for the free-tier rate limit, so they do not show the agent's real speed.

## The prompt improvement loop

`npm run improve:loop` lets a second agent, the coding agent, rewrite the invoice agent's [prompt](src/agent/prompt.md). It needs Docker and a real model.

```mermaid
flowchart LR
  F[Mistakes on learn cases] --> C[Coding agent in Docker]
  C -- new prompt --> S[Free checks, then 12 invoices]
  S --> V[All 72 dev cases + regression gate]
  V -- try again --> F
  V -- best prompt --> N[2 fresh trials: old vs new]
  N --> O[Holdout]
  O --> P[A person decides]
```

- **It cannot see the answers it is tested on.** The 96 cases are split into learn (36, full details), check (36, scores only) and holdout (24, never shown).
- **Its shell is locked down.** Commands run in a container with no network, no files from your computer and no API key.
- **It cannot change anything itself.** The loop writes a report and leaves `prompt.md` alone.
- **It stops by itself** at the target score, after 5 attempts, after 3 without a gain, or at a token limit. Progress is saved, so the same command continues after a crash.

Status: in the first run, the second attempt cut wrong fields from 12 to 3 on the dev cases, with no false approvals. The fresh trials and holdout are not finished, so that prompt has not been adopted.

## Design choices

- **The model extracts, code decides.** Approvals must be repeatable and explainable, so the rules are a pure function.
- **Least privilege.** Tools that can write are hidden from the model, and refused if it asks for them anyway.
- **Failures go to a person.** A crash, an exceeded budget or invalid output lands in the review queue.
- **False approvals are the main metric.** The gate allows no increase at all, because accuracy can look good while money leaks.
- **Invoice text is untrusted.** It never goes in the system prompt, and the test set includes prompt-injection attacks.

## Project layout

| Path | Contents |
| --- | --- |
| `src/agent/` | The invoice agent: its harness and prompt |
| `src/rules/` | Approval rules |
| `src/mcp/` | MCP server for the fake ERP, and its client |
| `src/llm/` | Gemini, Claude and scripted model adapters |
| `src/eval/` | Eval runner, graders, regression gate and LLM judge |
| `src/harness/` | The coding agent, its Docker sandbox and the improvement loop |
| `src/pipeline.ts`, `src/store.ts`, `src/trace.ts` | End-to-end flow, SQLite storage with an audit log, OpenTelemetry traces |
| `data/` | 96 synthetic invoices (12 scenarios, 8 each) and the fake ERP |
| `test/` | Offline tests, also run by CI on every push |

## Limits

- The data is synthetic, with three layouts. Real invoices are messier.
- The Gemini adapter does not read PDFs. The Claude adapter does, but every PDF goes to human review because there is no text layer to check values against.
- The ERP is a JSON file, and approval is only a recorded status. No payment is made.
