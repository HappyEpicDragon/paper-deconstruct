#!/usr/bin/env node
/**
 * Layer 4: codex cross-audit (design §3). Runs AFTER validate_model /
 * verify_quotes / render_report all pass. It adds an independent,
 * quote-verified, cross-model check on the JUDGMENT layer (support
 * verdicts, DESIGN_LINK_WEAK calls, whether "problem" is actually
 * established) — the one thing the three structural gates cannot check.
 * A model with every quote real and every field shape-valid can still
 * carry a wrong support verdict; nothing before this script catches that.
 *
 * Usage: node cross_audit.mjs <paper-dir>
 *
 * Five independent codex calls, each with a FIXED prompt template (never
 * authored live — design §3.4, references/audit-prompt-*.txt):
 *   chain 1: evidence -> claim                 (overreach / unsupported)
 *   chain 2: problem -> requirement -> method  (method-first stories)
 *   chain 3: assumption -> conclusion          (beyond-model-boundary)
 *   chain 4: mechanism -> problem              (is "problem" established)
 *   figure-recheck: one call per read-from-figure evidence item, BLIND —
 *     image + the paper's own prose quote about it, NEVER our reading.
 *
 * Every chain finding must anchor a verbatim paper.md quote (checked
 * with the same textnorm.findQuote verify_quotes.mjs uses); findings
 * that fail verification are discarded, never silently kept (§3.5).
 * Figure-recheck findings carry no quote — a vision judgment can't be
 * text-verified — so they're compared against the recorded
 * extraction.consistency.verdict instead.
 *
 * Disagreement handling (§3.6, NON-NEGOTIABLE):
 *   - codex flags something our model currently treats as sound
 *       -> CROSS-MODEL DISAGREEMENT, appended to judgment_queue with
 *          MECHANICAL if_a/if_b text keyed by issue_type (never
 *          live-authored), subject to the 10-item cap. Overflow is
 *          never dropped from the record — it stays an audit.findings
 *          entry with resolution "demoted-cap-overflow", visible in
 *          the evidence ledger even though it isn't in the queue.
 *   - codex flags something our model ALREADY flags the same way
 *     (claim/requirement/problem-part already support:none|conflicting
 *     or link:DESIGN_LINK_WEAK, or a figure whose recorded consistency
 *     already says contradicts/partial) -> convergence, ledger-only.
 *   - This script never overwrites an existing model field, and never
 *     adjudicates. Only a human resolving a queue item does that.
 *
 * Degradation (§3.8) is per-chain: a chain that errors/times out is
 * marked degraded in its own record and the run continues. If codex
 * itself is unavailable/unauthenticated, this script exits 2 WITHOUT
 * writing an audit object at all — it cannot run the same-model-family
 * subagent fallback itself (that needs the Agent tool, which only the
 * orchestrating agent has). See SKILL.md step 5 for that fallback.
 *
 * Raw codex stdout/schema/stderr per call are kept under
 * <paper-dir>/audit/ for traceability (same discipline as paper.raw.md).
 */
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { findQuote } from "./textnorm.mjs";

const SKILL_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const CHAIN_TIMEOUT_MS = 600 * 1000;
const FIGURE_TIMEOUT_MS = 300 * 1000;

const CHAINS = [
  { n: 1, name: "evidence-to-claim", file: "audit-prompt-chain1.txt" },
  { n: 2, name: "problem-to-method", file: "audit-prompt-chain2.txt" },
  { n: 3, name: "assumption-to-conclusion", file: "audit-prompt-chain3.txt" },
  { n: 4, name: "mechanism-to-problem", file: "audit-prompt-chain4.txt" },
];

// mechanical, fixed per issue_type — never authored per-instance
const IF_A_IF_B = {
  overreach: {
    if_a: "若你认为证据仍支撑该主张原有的强度：不改 model，仅记录审查异议于 note。",
    if_b: "若你认同审查方：把该 support 降一级（direct→indirect / indirect→none 或 conflicting，视差距大小），并在 note 写明理由。",
  },
  unsupported: {
    if_a: "若你认为已有证据/机制链条足以支撑：不改 model，仅记录审查异议于 note。",
    if_b: "若你认同审查方：support 改为 none，缺口写进 missing_links（若是 problem 部分）或 note（若是 claim）。",
  },
  method_first: {
    if_a: "若你认为该组件确由需求推出（删除测试成立）：不改 model，仅记录审查异议于 note。",
    if_b: "若你认同审查方：该 requirement 的 link 改为 DESIGN_LINK_WEAK。",
  },
  beyond_model_boundary: {
    if_a: "若你认为结论的表述范围与假设一致：不改 model，仅记录审查异议于 note。",
    if_b: "若你认同审查方：把结论的表述收窄到假设实际许可的范围，并把 support 相应降级。",
  },
  alternative_explanation: {
    if_a: "若你认为论文已排除该替代解释：不改 model，仅记录审查异议于 note。",
    if_b: "若你认同审查方：在 note 里补上这个替代解释，support 降级为 indirect 或更弱。",
  },
  missing_link: {
    if_a: "若你认为该缺口已被别处的机制/证据覆盖：不改 model，仅记录审查异议于 note。",
    if_b: "若你认同审查方：把这条缺口补进 problem.missing_links。",
  },
  "figure-mismatch": {
    if_a: "若你认同己方原读数：保留 extraction.consistency，把审查方分歧记进 note。",
    if_b: "若你认同审查方读数：修正 extraction.consistency.verdict（以及相关 claim 的 support，如适用），重跑三关卡。",
  },
};

function fail(msg, code = 1) {
  console.error(`FAIL: ${msg}`);
  process.exit(code);
}

function runCodex({ cwd, prompt, schemaFile, outFile, imagePath, timeoutMs }) {
  const args = [
    "exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "-C", cwd,
    // default reasoning effort ("none") is unreliable on fine-grained visual
    // judgments — observed the SAME figure re-read give three different
    // verdicts (contradicts/partial/confirms) across runs at the default;
    // "high" reproduced the correct answer consistently in testing
    "-c", "model_reasoning_effort=high",
  ];
  if (schemaFile) args.push("--output-schema", schemaFile);
  args.push("-o", outFile);
  if (imagePath) args.push("-i", imagePath);
  const res = spawnSync("codex", args, {
    input: prompt,
    encoding: "utf-8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stderr = res.stderr ?? "";
  if (res.error || res.status !== 0 || !existsSync(outFile)) {
    return {
      ok: false,
      stderr,
      error: res.error?.message
        ?? (res.signal ? `killed by ${res.signal} (likely timeout)` : `exit ${res.status}`),
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(outFile, "utf-8"));
  } catch (e) {
    return { ok: false, stderr, error: `output-schema JSON did not parse: ${e.message}` };
  }
  return { ok: true, stderr, parsed };
}

function parseProvenance(stderr) {
  return {
    model: stderr.match(/^model:\s*(\S+)/m)?.[1] ?? null,
    provider: stderr.match(/^provider:\s*(\S+)/m)?.[1] ?? null,
  };
}

function main() {
  const dir = process.argv[2];
  if (!dir) fail("usage: node cross_audit.mjs <paper-dir>", 2);
  const modelPath = join(dir, "paper-model.json");
  const textPath = join(dir, "source", "paper.md");
  if (!existsSync(modelPath) || !existsSync(textPath)) {
    fail(`${dir} does not look like a paper-dir (missing paper-model.json or source/paper.md)`);
  }
  const model = JSON.parse(readFileSync(modelPath, "utf-8"));
  const text = readFileSync(textPath, "utf-8");
  const hash = createHash("sha256").update(text).digest("hex");
  const pinned = (model.meta?.source_hash || "").match(/sha256:([0-9a-f]+)/)?.[1];
  if (!pinned || !hash.startsWith(pinned)) {
    fail("source_hash missing or mismatched — run verify_quotes.mjs and fix that before auditing");
  }

  const preflight = spawnSync("codex", ["--version"], { encoding: "utf-8" });
  if (preflight.error) {
    fail(
      "codex CLI not found/unauthenticated — cannot audit. This is NOT a silent skip: " +
        "per design §3.8, run the same-model-family subagent fallback yourself and write " +
        "`audit` by hand with degraded:true, auditor:'claude-subagent', and the reason. " +
        "Do not leave `audit` as null and claim the run is complete.",
      2,
    );
  }

  const auditDir = join(dir, "audit");
  mkdirSync(auditDir, { recursive: true });

  const findings = []; // {id, source, target_id, issue_type, statement, quote, section, verdict?, note?}
  const chainStatus = [];
  let discardedUnverifiable = 0;
  let provenance = { model: null, provider: null };

  for (const chain of CHAINS) {
    // Files are INLINED into the prompt (not exposed on disk for codex to
    // shell-read) so this stays -s read-only with no shell exec needed at
    // all: this container's kernel has no unprivileged user namespaces, so
    // codex's sandboxed shell access (bwrap) is unconditionally broken here
    // regardless of read-only vs write — the alternative (danger-full-access)
    // would hand an externally-facing model, fed third-party paper content,
    // unrestricted shell on the host. Inlining sidesteps the tradeoff
    // entirely instead of accepting it.
    const work = mkdtempSync(join(tmpdir(), `audit-c${chain.n}-`));
    copyFileSync(join(SKILL_DIR, "assets", "audit-output.schema.json"), join(work, "schema.json"));
    const template = readFileSync(join(SKILL_DIR, "references", chain.file), "utf-8");
    const promptText = `${template}\n\n=== paper.md ===\n${text}\n\n=== paper-model.json ===\n${JSON.stringify(model, null, 2)}\n`;
    const outFile = join(work, "result.json");

    console.error(`[chain ${chain.n}] running (${chain.name})…`);
    const r = runCodex({
      cwd: work, prompt: promptText, schemaFile: join(work, "schema.json"),
      outFile, timeoutMs: CHAIN_TIMEOUT_MS,
    });

    writeFileSync(join(auditDir, `chain${chain.n}.prompt.txt`), promptText, "utf-8");
    writeFileSync(join(auditDir, `chain${chain.n}.stderr.log`), r.stderr ?? "", "utf-8");
    if (r.ok) copyFileSync(outFile, join(auditDir, `chain${chain.n}.result.json`));

    if (!r.ok) {
      console.error(`[chain ${chain.n}] ⚠ DEGRADED: ${r.error}`);
      chainStatus.push({ chain: chain.n, name: chain.name, degraded: true, reason: r.error, findings: 0 });
      rmSync(work, { recursive: true, force: true });
      continue;
    }
    if (!provenance.model) provenance = parseProvenance(r.stderr);

    const raw = Array.isArray(r.parsed.findings) ? r.parsed.findings : [];
    let kept = 0;
    for (const f of raw) {
      if (typeof f.quote !== "string" || !findQuote(f.quote, text)) {
        discardedUnverifiable++;
        continue;
      }
      kept++;
      findings.push({
        id: `AUD${findings.length + 1}`,
        source: `chain${chain.n}`,
        target_id: f.target_id,
        issue_type: f.issue_type,
        statement: f.statement,
        quote: f.quote,
        section: f.section,
      });
    }
    console.error(`[chain ${chain.n}] ${kept}/${raw.length} findings quote-verified`);
    chainStatus.push({ chain: chain.n, name: chain.name, degraded: false, findings: kept });
    rmSync(work, { recursive: true, force: true });
  }

  // --- figure-recheck: one blind call per read-from-figure evidence item ---
  const figureTemplate = readFileSync(join(SKILL_DIR, "references", "audit-prompt-figure-recheck.txt"), "utf-8");
  const figureSchema = join(SKILL_DIR, "assets", "audit-figure-recheck.schema.json");
  const allClaims = [...(model.claims ?? []), ...(model.contribution_claims ?? [])];
  const figureEvidence = (model.evidence ?? []).filter(
    (e) => e.type === "figure" && e.extraction?.method === "read-from-figure",
  );
  let figureRechecks = 0;
  for (const e of figureEvidence) {
    const imagePath = e.extraction.image.startsWith("source/")
      ? join(dir, e.extraction.image)
      : join(dir, "source", "images", e.extraction.image);
    if (!existsSync(imagePath)) {
      console.error(`[figure-recheck] ⚠ SKIPPED ${e.id}: image not found at ${imagePath}`);
      continue;
    }
    const linked = allClaims.filter((c) => (c.evidence ?? []).includes(e.id));
    const contextLines = linked.length
      ? linked.map((c) => `- [${c.section}] "${c.quote}"`).join("\n")
      : "(no specific descriptive claim in the model links to this figure — describe what you see.)";
    const prompt =
      `The paper's own prose describing this figure (verbatim quotes, section refs):\n${contextLines}\n\n${figureTemplate}`;

    const work = mkdtempSync(join(tmpdir(), `audit-fig-`));
    const outFile = join(work, "result.json");
    console.error(`[figure-recheck] ${e.id} (${e.section})…`);
    const r = runCodex({
      cwd: work, prompt, schemaFile: figureSchema, outFile,
      imagePath, timeoutMs: FIGURE_TIMEOUT_MS,
    });
    writeFileSync(join(auditDir, `figure-${e.id}.stderr.log`), r.stderr ?? "", "utf-8");
    if (r.ok) copyFileSync(outFile, join(auditDir, `figure-${e.id}.result.json`));
    if (!r.ok) {
      console.error(`[figure-recheck] ⚠ DEGRADED ${e.id}: ${r.error}`);
      rmSync(work, { recursive: true, force: true });
      continue;
    }
    if (!provenance.model) provenance = parseProvenance(r.stderr);
    figureRechecks++;
    const ourVerdict = e.extraction.consistency?.verdict ?? null;
    const codexVerdict = r.parsed.verdict;
    findings.push({
      id: `AUD${findings.length + 1}`,
      source: "figure-recheck",
      target_id: e.id,
      issue_type: "figure-mismatch",
      statement: r.parsed.note,
      quote: null,
      section: e.section,
      verdict: codexVerdict,
      agrees: ourVerdict === codexVerdict,
    });
    console.error(`[figure-recheck] ${e.id}: ours=${ourVerdict ?? "(unset)"} codex=${codexVerdict} ${ourVerdict === codexVerdict ? "✓ agree" : "⚠ DISAGREE"}`);
    rmSync(work, { recursive: true, force: true });
  }

  // --- classify each finding: convergence (ledger-only) vs disagreement (queue) ---
  const idIndex = new Map();
  for (const list of [
    model.mechanism_graph, model.assumptions, model.prior_work_criticism,
    model.contribution_claims, model.claims, model.evidence, model.requirements,
    model.method_components,
  ]) for (const it of list ?? []) if (it.id) idIndex.set(it.id, it);
  const problemParts = {
    "problem.mechanism": model.problem?.mechanism,
    "problem.consequence": model.problem?.consequence,
    "problem.insufficiency": model.problem?.insufficiency,
    "problem.significance": model.problem?.significance,
  };

  function alreadyFlagged(f) {
    if (f.source === "figure-recheck") return f.agrees;
    const t = idIndex.get(f.target_id) ?? problemParts[f.target_id];
    if (!t) return false; // unknown target -> treat as disagreement, surfaced for a human to reconcile
    if (t.support === "none" || t.support === "conflicting") return true;
    if (t.link === "DESIGN_LINK_WEAK") return true;
    return false;
  }

  const queue = model.judgment_queue ?? [];
  let demoted = 0;
  for (const f of findings) {
    const converges = alreadyFlagged(f);
    if (converges) {
      f.resolution = "ledger-agree";
      continue;
    }
    if (queue.length >= 10) {
      f.resolution = "demoted-cap-overflow";
      demoted++;
      continue;
    }
    const template = IF_A_IF_B[f.issue_type] ?? IF_A_IF_B.unsupported;
    const qid = `Q-AUD${queue.filter((q) => q.id.startsWith("Q-AUD")).length + 1}`;
    queue.push({
      id: qid,
      hook: f.source === "figure-recheck"
        ? `${f.target_id} audit: codex 独立读图判定为 ${f.verdict}，与已记录的 consistency 不一致`
        : `${f.target_id} audit: codex 判定 ${f.issue_type}`,
      hook_refs: idIndex.has(f.target_id) || problemParts[f.target_id] !== undefined ? [f.target_id] : [],
      flags: ["CROSS-MODEL DISAGREEMENT"],
      question: f.statement,
      evidence_refs: [],
      if_a: template.if_a,
      if_b: template.if_b,
      human_answer: null,
    });
    f.resolution = "queued";
    f.queue_ref = qid;
  }
  model.judgment_queue = queue;

  model.audit = {
    auditor: "codex",
    auditor_model: provenance.model,
    auditor_provider: provenance.provider,
    chains_run: chainStatus,
    figure_rechecks: figureRechecks,
    discarded_unverifiable: discardedUnverifiable,
    demoted_to_ledger_count: demoted,
    degraded: chainStatus.some((c) => c.degraded),
    findings,
    date: new Date().toISOString().slice(0, 10),
  };

  writeFileSync(modelPath, JSON.stringify(model, null, 2) + "\n", "utf-8");
  const queuedCount = findings.filter((f) => f.resolution === "queued").length;
  const agreeCount = findings.filter((f) => f.resolution === "ledger-agree").length;
  console.error(
    `\nok: ${findings.length} findings (${queuedCount} queued as disagreements, ${agreeCount} converge, ` +
      `${demoted} demoted-cap-overflow, ${discardedUnverifiable} discarded unverifiable) -> ${modelPath}`,
  );
  console.error("Re-run validate_model.mjs / verify_quotes.mjs / render_report.mjs now.");
}

main();
