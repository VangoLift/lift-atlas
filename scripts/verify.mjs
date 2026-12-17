#!/usr/bin/env node
/**
 * Verification gate for the standalone Lift Atlas project.
 * Runs static checks, rebuilds data + OG image, executes data/UI tests and
 * validates the Cloudflare static-assets bundle with `wrangler deploy --dry-run`.
 * Full output goes to .opencode/verify/verify.log (gitignored).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const logDir = join(root, ".opencode", "verify");
mkdirSync(logDir, { recursive: true });
const logPath = join(logDir, "verify.log");

const blocks = [];
let failed = false;

function run(label, command, args, extraEnv = {}) {
  const started = Date.now();
  const res = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true", ...extraEnv },
    maxBuffer: 32 * 1024 * 1024,
  });
  const output = `${res.stdout || ""}${res.stderr || ""}`.trim();
  const ok = res.status === 0;
  if (!ok) failed = true;
  const header = `\n$ ${command} ${args.join(" ")}\nexit=${res.status} time=${Date.now() - started}ms`;
  blocks.push(`${header}\n${output}`);
  console.log(`${ok ? "✓" : "✗"} ${label} (exit ${res.status}, ${Date.now() - started}ms)`);
  if (!ok) console.log(output.split("\n").slice(-18).join("\n"));
  return ok;
}

// G1 — syntax / static checks
const jsFiles = [
  "public/js/app.js",
  "public/js/charts.js",
  "scripts/build-data.mjs",
  "scripts/build-pages.mjs",
  "scripts/build-og.mjs",
  "scripts/download-data.mjs",
  "scripts/fetch-patents.mjs",
  "scripts/serve.mjs",
];
let syntaxOk = true;
for (const f of jsFiles) {
  if (!run(`syntax ${f}`, "node", ["--check", f])) syntaxOk = false;
}

// Rebuild generated artifacts from the cached open-data snapshot.
run("data build", "node", ["scripts/build-data.mjs"]);
run("static pages build", "node", ["scripts/build-pages.mjs"]);
run("OG image build", "node", ["scripts/build-og.mjs"]);

// G2/G3 — data invariants + Playwright UI behavior
run("tests (data + UI)", "pnpm", ["test"]);

// Deployment bundle smoke test (no credentials needed for --dry-run).
run("wrangler deploy dry-run", "pnpm", ["exec", "wrangler", "deploy", "--dry-run", "--outdir", ".cache/wrangler-dry"]);

// Local asset reference audit: every relative ./ path in index.html exists in public/.
const html = await (await import("node:fs/promises")).readFile(join(root, "public", "index.html"), "utf8");
const refs = [...html.matchAll(/(?:src|href)="(\.\/[^"#?]+)"/g)].map((m) => m[1]);
const missing = [];
for (const ref of new Set(refs)) {
  const path = join(root, "public", ref.replace(/^\.\//, ""));
  if (!existsSync(path)) missing.push(ref);
}
if (missing.length) {
  failed = true;
  blocks.push(`\n$ asset reference audit\nMISSING: ${missing.join(", ")}`);
  console.log(`✗ asset reference audit — missing ${missing.join(", ")}`);
} else {
  console.log(`✓ asset reference audit (${new Set(refs).size} local references resolved)`);
  blocks.push(`\n$ asset reference audit\nOK: ${new Set(refs).size} local references resolved`);
}

// Scope report
const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
const scopeFiles = status.stdout.split("\n").filter(Boolean);
const evidenceFiles = existsSync(logDir) ? readdirSync(logDir).sort() : [];
blocks.push(`\n$ git status --porcelain\n${status.stdout.trim() || "(clean)"}`);
blocks.push(`\nEvidence directory: ${logDir}\nFiles: ${evidenceFiles.join(", ")}`);

const banner = `Lift Atlas verification — ${new Date().toISOString()}\nCommand log (${syntaxOk ? "syntax OK" : "syntax FAIL"})`;
writeFileSync(logPath, `${banner}\n${blocks.join("\n")}\n`);
console.log(`\nLog written to ${logPath}`);
console.log(`Scope: ${scopeFiles.length} untracked/changed paths in standalone repo (new project; vangolift untouched).`);
process.exit(failed ? 1 : 0);
