# Night Shift Agent Tracing (Sentry)

Two-agent README/script drift patrol (Inspector tools + Reviewer model), instrumented with
Sentry Agent Tracing (`gen_ai.invoke_agent` → `gen_ai.execute_tool` + `gen_ai.chat`).
Submission for the Sentry Agent Tracing Challenge. #sentrychallenge

## Run
```bash
npm install
export MODEL_API_KEY=<your OpenAI-compatible API key>
# optional: MODEL_API_BASE, MODEL_NAME
SENTRY_DSN=<your free Developer plan DSN> ROUNDS=5 node experiment.mjs
```
Without `SENTRY_DSN` it dry-runs: spans serialize to a local capture transport and never
leave the machine. `sendDefaultPii: false`; only the synthetic fixture in
`fixtures/sample-project` is inspected. DSN and API key are read from the environment
only — never commit them.

## Experiment
- **v1-naive**: full inspection JSON in the prompt, no output validation.
- **v2-guarded**: findings summary only; output must quote a finding verbatim, else the
  deterministic template report is served (`fallback.used` span attribute).

Results land in `results/experiment.json`. The committed results are from the real
2026-12-26 run (10 rounds sent to Sentry Cloud): v1 input 258 tokens/round vs v2 124
(−52%), total 558 vs 333 (−40%), latency 6.57s vs 4.81s (−27%), fallbacks 0/5.
