#!/usr/bin/env node
/**
 * Render the human-reading layer from paper-model.json.
 *
 * Usage: node render_report.mjs <paper-dir>
 *   reads  <paper-dir>/paper-model.json + <paper-dir>/source/paper.md
 *   writes <paper-dir>/paper-map.md        (daily-read view, target <= 2 pages)
 *          <paper-dir>/judgment-queue.md   (the questions only YOU can answer)
 *          <paper-dir>/evidence-ledger.md  (audit material: every quote, verified)
 *
 * Discipline: this is a RENDERER, not an author. Reports contain ONLY
 * information present in paper-model.json — if a report needs a sentence
 * the model lacks, that is a schema gap to fix in the model, never prose
 * to invent here. Every quote is re-verified against the canonical text
 * at render time and annotated; the source_hash pin is checked first.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findQuote } from "./textnorm.mjs";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node render_report.mjs <paper-dir>");
  process.exit(2);
}
const model = JSON.parse(readFileSync(join(dir, "paper-model.json"), "utf-8"));
const text = readFileSync(join(dir, "source", "paper.md"), "utf-8");

// --- source_hash pin -----------------------------------------------------
const hash = createHash("sha256").update(text).digest("hex");
const pinned = (model.meta.source_hash || "").match(/sha256:([0-9a-f]+)/)?.[1];
const hashOk = pinned ? hash.startsWith(pinned) : null;
if (hashOk === false) {
  console.error("⚠ source_hash mismatch: model quotes are anchored to a DIFFERENT canonical text. Re-verify and migrate quotes before trusting these reports.");
}

// --- quote verification --------------------------------------------------
let qPass = 0, qFail = 0;
function vq(quote) {
  if (typeof quote !== "string") return "";
  if (findQuote(quote, text)) { qPass++; return "✓"; }
  qFail++; return "✗UNVERIFIED";
}
const tag = (o) => [o.origin, o.support].filter(Boolean).join("/");

// --- paper-map.md --------------------------------------------------------
const m = model;
const map = [];
map.push(`# Paper Map — ${m.meta.title}`);
map.push("");
map.push(`> ${m.meta.proposed_name} · ${m.meta.authors}`);
const auditLine = m.audit
  ? (() => {
      const fs = m.audit.findings ?? [];
      const demoted = fs.filter((f) => f.resolution === "demoted-cap-overflow").length;
      return `${m.audit.auditor}(${m.audit.auditor_model ?? "?"}) · ${m.audit.date}` +
        `${m.audit.degraded ? " ⚠DEGRADED" : ""} · ` +
        `${fs.filter((f) => f.resolution === "queued").length} queued` +
        (demoted ? ` · ⚠ ${demoted} more in evidence-ledger（queue 已满 10 条，未进 queue 不代表不重要）` : "");
    })()
  : "none yet";
map.push(`> model: ${m.meta.mode} · ${m.meta.date} · audit: ${auditLine}`);
map.push("");
map.push("## 一句话世界");
map.push("");
map.push(m.system.world);
if (m.system.world_note) map.push(`\n(${tag(m.system.world_note)}) ${m.system.world_note.statement}`);
map.push("");
map.push("## Problem（四段式）");
map.push("");
for (const part of ["mechanism", "consequence", "insufficiency", "significance"]) {
  const p = m.problem[part];
  map.push(`- **${part}** (${tag(p)}): ${p.statement}${p.note ? ` — ${p.note}` : ""}`);
}
map.push(m.problem.missing_links?.length
  ? `- **Missing link:** ${m.problem.missing_links.join("; ")}`
  : "- Missing link: 无（四段俱全）");
map.push("");
map.push("## Mechanism graph");
map.push("");
for (const e of m.mechanism_graph) {
  map.push(`- ${e.id} (${tag(e)}): ${e.from} —${e.relation}→ ${e.to}`);
}
map.push("");
map.push("## Contribution claims × 证据状态");
map.push("");
map.push("| id | 主张 | support | 备注 |");
map.push("|---|---|---|---|");
for (const c of m.contribution_claims) {
  map.push(`| ${c.id} | ${c.statement} | **${c.support}** | ${c.note ?? ""} |`);
}
map.push("");
map.push("## 性能主张 × 证据状态");
map.push("");
map.push("| id | 主张 | 证据 | support | 备注 |");
map.push("|---|---|---|---|---|");
for (const c of m.claims) {
  map.push(`| ${c.id} | ${c.statement} | ${c.evidence.join(",") || "—"} | **${c.support}** | ${c.note ?? ""} |`);
}
// text-vs-figure mismatches are first-class findings: surface them where
// the reader looks, not only in the ledger
const mismatches = m.evidence.filter((e) => e.extraction?.consistency && e.extraction.consistency.verdict !== "confirms");
if (mismatches.length) {
  map.push("");
  map.push("## ⚠ 图文核对不一致");
  map.push("");
  for (const e of mismatches) {
    const c = e.extraction.consistency;
    map.push(`- **${e.id}** (${e.section}, ${c.verdict}): ${e.statement}${c.note ? ` ｜ ${c.note}` : ""}`);
  }
}
map.push("");
map.push("## Requirements → Method components");
map.push("");
for (const r of m.requirements) {
  map.push(`- ${r.id} ← ${r.from_problem} → [${r.met_by.join(", ")}] **${r.link}**: ${r.statement.replace("[RECONSTRUCTED] ", "")}${r.note ? ` — ${r.note}` : ""}`);
}
map.push("");
map.push("## Assumptions（详见 ledger）");
map.push("");
for (const a of m.assumptions) {
  map.push(`- ${a.id} (${tag(a)})${a.support === "conflicting" ? " ⚠矛盾" : ""}: ${a.statement}`);
}
map.push("");
map.push("排除在世界之外的因素：" + m.system.excluded_factors.map((x) => `${x.id} ${x.statement.split("：")[0].split(":")[0]}`).join("；"));
map.push("");
map.push("## 需要你判断（详见 judgment-queue.md）");
map.push("");
for (const q of m.judgment_queue) {
  map.push(`- **${q.id}** [${q.hook}] ${q.question.split("？")[0].split("?")[0]}？${q.human_answer ? " → 已回答" : ""}`);
}

// --- judgment-queue.md ---------------------------------------------------
const jq = [];
jq.push(`# Judgment Queue — ${m.meta.proposed_name}`);
jq.push("");
jq.push("每个问题挂在一个具体结构缺口上，并写明两个分支各自的决策后果。回答后用 resolve 回写 model。");
for (const q of m.judgment_queue) {
  jq.push("");
  jq.push(`## ${q.id} ${q.human_answer ? "✅ 已回答" : "☐ 待回答"}`);
  jq.push("");
  jq.push(`挂点：${q.hook}${q.evidence_refs?.length ? ` · 证据: ${q.evidence_refs.join(", ")}` : ""}`);
  jq.push("");
  jq.push(q.question);
  jq.push("");
  jq.push(`- 若 A：${q.if_a}`);
  jq.push(`- 若 B：${q.if_b}`);
  if (q.human_answer) { jq.push(""); jq.push(`**你的回答：** ${q.human_answer}`); }
}

// --- evidence-ledger.md --------------------------------------------------
const el = [];
el.push(`# Evidence Ledger — ${m.meta.proposed_name}`);
el.push("");
el.push(`正典文本：${m.meta.source_text}`);
el.push(`source_hash 钉: ${hashOk === null ? "未记录" : hashOk ? "匹配 ✓" : "**不匹配 ✗ — quote 状态不可信**"}`);
el.push("");
const sec = (title) => { el.push(""); el.push(`## ${title}`); el.push(""); };
if (m.system.world_note) {
  sec("World note");
  const w = m.system.world_note;
  el.push(`- (${tag(w)}) ${w.statement}`);
  el.push(`  - quote ${vq(w.quote)} [${w.section}]: "${w.quote}"`);
}
sec("Assumptions");
for (const a of m.assumptions) {
  el.push(`- **${a.id}** (${tag(a)})${a.support === "conflicting" ? " **⚠ 矛盾**" : ""} ${a.statement}`);
  el.push(`  - quote ${vq(a.quote)} [${a.section}]: "${a.quote}"`);
  if (a.quote2) el.push(`  - quote2 ${vq(a.quote2)} [${a.section2 ?? a.section}]: "${a.quote2}"`);
}
sec("作者对已有工作的批评（原话）");
for (const k of m.prior_work_criticism) {
  el.push(`- **${k.id}** → ${k.target}${k.note ? `（${k.note}）` : ""}`);
  el.push(`  - quote ${vq(k.quote)} [${k.section}]: "${k.quote}"`);
}
sec("Contribution claims");
for (const c of m.contribution_claims) {
  el.push(`- **${c.id}** (support: ${c.support}) ${c.statement}`);
  el.push(`  - quote ${vq(c.quote)} [${c.section}]: "${c.quote}"`);
  if (c.quote2) el.push(`  - quote2 ${vq(c.quote2)} [${c.section}]: "${c.quote2}"`);
}
sec("性能主张");
for (const c of m.claims) {
  el.push(`- **${c.id}** (support: ${c.support}) ${c.statement}`);
  el.push(`  - quote ${vq(c.quote)} [${c.section}]: "${c.quote}"`);
  if (c.quote2) el.push(`  - quote2 ${vq(c.quote2)} [${c.section}]: "${c.quote2}"`);
}
sec("Evidence items");
for (const e of m.evidence) {
  const x = e.extraction;
  const flag = x
    ? ` **[figure — 视觉提取，文本不可核验]**`
    : e.verifiable === false ? " **[figure — 文本不可核验]**" : "";
  el.push(`- **${e.id}** (${e.type}, ${e.section})${flag} ${e.statement}`);
  el.push(`  - quote ${vq(e.quote)}: "${e.quote}"`);
  if (e.quote2) el.push(`  - quote ${vq(e.quote2)}: "${e.quote2}"`);
  if (x) {
    el.push(`  - 读图: ${x.image}${x.reader ? ` · ${x.reader}` : ""}${x.precision ? ` · 精度 ${x.precision}` : ""}`);
    if (x.consistency) {
      const mark = { confirms: "一致 ✓", partial: "部分一致 ~", contradicts: "**与正文矛盾 ⚠**" }[x.consistency.verdict] ?? x.consistency.verdict;
      el.push(`  - 图文核对: ${mark}${x.consistency.note ? ` — ${x.consistency.note}` : ""}`);
    }
  }
  if (e.conditions) el.push(`  - 成立条件: ${e.conditions}`);
}
sec("Mechanism graph（带 quote）");
for (const e of m.mechanism_graph) {
  el.push(`- **${e.id}** (${tag(e)}) ${e.from} —${e.relation}→ ${e.to}${e.note ? `（${e.note}）` : ""}`);
  el.push(`  - quote ${vq(e.quote)} [${e.section}]: "${e.quote}"`);
}
sec("Problem 四段式（带 quote）");
for (const part of ["mechanism", "consequence", "insufficiency", "significance"]) {
  const p = m.problem[part];
  el.push(`- **${part}** (${tag(p)}) quote ${vq(p.quote)} [${p.section}]: "${p.quote}"`);
}
if (m.audit) {
  sec(`审查层发现 (codex audit · ${m.audit.auditor_model ?? "?"} · ${m.audit.date})`);
  el.push(`chains: ${(m.audit.chains_run ?? []).map((c) => `${c.name}${c.degraded ? "⚠" : ""}(${c.findings})`).join(", ")} · 读图复核: ${m.audit.figure_rechecks ?? 0} · 丢弃(quote 不验): ${m.audit.discarded_unverifiable}`);
  for (const f of m.audit.findings ?? []) {
    const mark = { queued: "→ queue " + f.queue_ref, "ledger-agree": "= 与本模型判定一致（未进 queue）", "demoted-cap-overflow": "⚠ queue 已满，降入本表" }[f.resolution] ?? f.resolution;
    el.push(`- **${f.id}** (${f.source} → ${f.target_id}, ${f.issue_type}) ${mark}`);
    el.push(`  ${f.statement}`);
    if (f.quote) el.push(`  - quote ${vq(f.quote)} [${f.section}]: "${f.quote}"`);
    else if (f.verdict) el.push(`  - 独立读图判定: ${f.verdict}（vision judgment，不可 quote 校验）`);
  }
}
sec("Schema discoveries（给 skill 迭代用）");
for (const s of m.schema_discoveries ?? []) el.push(`- ${s}`);

// --- write ---------------------------------------------------------------
const mapText = map.join("\n") + "\n";
writeFileSync(join(dir, "paper-map.md"), mapText, "utf-8");
writeFileSync(join(dir, "judgment-queue.md"), jq.join("\n") + "\n", "utf-8");
writeFileSync(join(dir, "evidence-ledger.md"), el.join("\n") + "\n", "utf-8");

const mapLines = mapText.split("\n").length;
console.error(
  `ok: paper-map.md (${mapLines} lines${mapLines > 130 ? " — ⚠ 超出两页目标，压缩 model 的 statement/note" : ""}), ` +
    `judgment-queue.md, evidence-ledger.md | quotes: ${qPass} ✓, ${qFail} ✗` +
    (hashOk === false ? " | ⚠ SOURCE HASH MISMATCH" : ""),
);
process.exit(qFail > 0 || hashOk === false ? 1 : 0);
