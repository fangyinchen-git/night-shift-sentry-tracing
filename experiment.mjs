// Night Shift drift-inspector agent, instrumented with Sentry Agent Tracing.
// v1-naive: full inspection JSON in prompt, no output validation (the original failure mode).
// v2-guarded: drift summary only + output must cite a finding, else deterministic template fallback.
// DSN comes from SENTRY_DSN env only. Without it, envelopes are captured locally (dry run)
// so span structure can be verified; with it, real traces go to Sentry. Synthetic fixture only.
import * as Sentry from "@sentry/node";
import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { inspectProject } from "./src/inspector.js";
import { templateReport } from "./src/reviewer.js";

const FIXTURE = new URL("./fixtures/sample-project", import.meta.url).pathname;
const ROUNDS = Number(process.env.ROUNDS || 5);
const captured = [];

Sentry.init({
  // Dry-run placeholder DSN + local transport: spans serialize but never leave the machine.
  dsn: process.env.SENTRY_DSN || "https://public@o0.ingest.sentry.io/0",
  environment: process.env.SENTRY_ENV || "experiment",
  tracesSampleRate: 1.0,
  sendDefaultPii: false,
  ...(process.env.SENTRY_DSN ? {} : {
    transport: () => ({
      send: async (envelope) => { captured.push(envelope); return { statusCode: 200 }; },
      flush: async () => true,
    }),
  }),
});

function callModel(prompt, cacheKey) {
  return new Promise((resolve, reject) => {
    const p = spawn("python3", ["model_bridge.py"], { cwd: new URL(".", import.meta.url).pathname });
    let out = "", err = "";
    const timer = setTimeout(() => { p.kill(); reject(new Error("model timeout 180s")); }, 180_000);
    p.stdout.on("data", d => out += d);
    p.stderr.on("data", d => err += d);
    p.on("error", reject);
    p.on("close", code => { clearTimeout(timer);
      code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`bridge ${code}: ${err.slice(-300)}`)); });
    p.stdin.end(JSON.stringify({ prompt, cache_key: cacheKey }));
  });
}

async function toolSpan(name, fn) {
  return Sentry.startSpan(
    { name: `execute_tool ${name}`, op: "gen_ai.execute_tool",
      attributes: { "gen_ai.tool.name": name, "gen_ai.operation.name": "execute_tool" } },
    async (span) => {
      const t0 = performance.now();
      const out = await fn();
      span.setAttribute("tool.latency_ms", Math.round(performance.now() - t0));
      return out;
    });
}

async function oneRound(variant, round) {
  return Sentry.startSpan(
    { name: "invoke_agent night-shift-reviewer", op: "gen_ai.invoke_agent",
      attributes: { "gen_ai.agent.name": "night-shift-reviewer", "gen_ai.operation.name": "invoke_agent",
                    "experiment.variant": variant, "experiment.round": round } },
    async (agentSpan) => {
      const inspection = await toolSpan("inspect_project", () => inspectProject(FIXTURE));
      agentSpan.setAttribute("drift.count", inspection.findings.length);
      await toolSpan("summarize_findings", async () => inspection.summary);

      const prompt = variant === "v1-naive"
        ? `You are the Reviewer agent on a night shift. Given this JSON inspection, write a short morning report in Markdown naming the 3 most important fixes first.\n${JSON.stringify(inspection)}`
        : `You are the Reviewer agent. Write a short Markdown morning report. You MUST quote at least one finding detail verbatim in backticks. Findings:\n${inspection.findings.map(f => `- [${f.severity}] (${f.type}) ${f.detail}`).join("\n")}`;

      const res = await Sentry.startSpan(
        { name: "chat gpt-6.3-astra", op: "gen_ai.chat",
          attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-6.3-astra",
                        "gen_ai.system": "openai-compatible" } },
        async (span) => {
          const r = await callModel(prompt, `sentry-night-shift-${variant}`);
          const u = r.usage || {};
          span.setAttributes({
            "gen_ai.usage.input_tokens": u.prompt_tokens ?? 0,
            "gen_ai.usage.output_tokens": u.completion_tokens ?? 0,
            "gen_ai.usage.total_tokens": u.total_tokens ?? 0,
            "model.latency_ms": r.latency_ms,
            "prompt.chars": prompt.length,
          });
          return r;
        });

      let fallback = false, valid = true;
      if (variant === "v2-guarded") {
        valid = inspection.findings.some(f => res.text.includes(f.detail.slice(0, 40)));
        if (!valid) fallback = true; // templateReport(inspection, round) would be served instead
      }
      agentSpan.setAttributes({ "fallback.used": fallback, "output.valid": valid });
      const u = res.usage || {};
      return { variant, round, findings: inspection.findings.length, promptChars: prompt.length,
               inputTokens: u.prompt_tokens ?? null, outputTokens: u.completion_tokens ?? null,
               totalTokens: u.total_tokens ?? null, latencyMs: res.latency_ms,
               cachedTokens: u.prompt_tokens_details?.cached_tokens ?? null,
               valid, fallback, outputChars: res.text.length };
    });
}

const results = [];
for (const variant of ["v1-naive", "v2-guarded"])
  for (let r = 1; r <= ROUNDS; r++) {
    const row = await oneRound(variant, r);
    results.push(row);
    console.log(JSON.stringify(row));
  }
await Sentry.flush(10_000);
await mkdir("results", { recursive: true });
await writeFile("results/experiment.json", JSON.stringify(
  { ranAt: new Date().toISOString(), dsnMode: process.env.SENTRY_DSN ? "sentry-cloud" : "local-capture",
    envelopesCaptured: captured.length, results }, null, 2));
console.log(`done: ${results.length} rounds, mode=${process.env.SENTRY_DSN ? "sentry-cloud" : "local-capture"}, envelopes=${captured.length}`);
