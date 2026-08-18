#!/usr/bin/env node
/**
 * Structural gate for paper-model.json: implements the machine-checkable
 * subset of assets/paper-model.schema.json (zero-dependency — no ajv),
 * plus referential integrity and the judgment-queue hard constraints.
 *
 * Usage: node validate_model.mjs <paper-dir>
 * Exit:  0 ok (warnings allowed) · 1 errors · 2 usage
 *
 * Checks quote PRESENCE and shape only — quote TRUTH is verify_quotes.mjs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: node validate_model.mjs <paper-dir>"); process.exit(2); }
const m = JSON.parse(readFileSync(join(dir, "paper-model.json"), "utf-8"));

const errors = [], warnings = [];
const err = (s) => errors.push(s);
const warn = (s) => warnings.push(s);

const ORIGIN = new Set(["stated", "reconstructed", "human"]);
const SUPPORT = new Set(["direct", "indirect", "none", "conflicting"]);

// --- required top-level sections ----------------------------------------
for (const k of ["meta", "system", "problem", "mechanism_graph", "assumptions",
  "prior_work_criticism", "contribution_claims", "claims", "evidence",
  "requirements", "method_components", "judgment_queue"]) {
  if (!(k in m)) err(`missing top-level section: ${k}`);
}
if (!("audit" in m)) err("missing top-level key: audit (must be null until the audit layer runs, never absent)");
if (errors.length) { report(); }

// --- meta ---------------------------------------------------------------
for (const k of ["title", "source_text", "source_hash", "mode", "date"]) {
  if (!m.meta?.[k]) err(`meta.${k} missing`);
}
if (m.meta?.source_hash && !/sha256:[0-9a-f]{8,}/.test(m.meta.source_hash)) {
  err("meta.source_hash must contain sha256:<hex>");
}

// --- collect ids, check uniqueness --------------------------------------
const ids = new Map(); // id -> where
function reg(item, where) {
  if (!item.id) { err(`${where}: entry without id`); return; }
  if (ids.has(item.id)) err(`duplicate id ${item.id} (${ids.get(item.id)} vs ${where})`);
  else ids.set(item.id, where);
}
const lists = {
  "system.excluded_factors": m.system?.excluded_factors ?? [],
  mechanism_graph: m.mechanism_graph ?? [],
  assumptions: m.assumptions ?? [],
  prior_work_criticism: m.prior_work_criticism ?? [],
  contribution_claims: m.contribution_claims ?? [],
  claims: m.claims ?? [],
  evidence: m.evidence ?? [],
  requirements: m.requirements ?? [],
  method_components: m.method_components ?? [],
  judgment_queue: m.judgment_queue ?? [],
};
for (const [where, list] of Object.entries(lists)) for (const it of list) reg(it, where);

// --- enums + quote presence ---------------------------------------------
function checkAnchored(it, where, { quoteRequired = true } = {}) {
  if (it.origin && !ORIGIN.has(it.origin)) err(`${where} ${it.id ?? ""}: bad origin '${it.origin}'`);
  if (it.support && !SUPPORT.has(it.support)) err(`${where} ${it.id ?? ""}: bad support '${it.support}'`);
  if (quoteRequired) {
    if (!it.quote) err(`${where} ${it.id ?? ""}: quote missing`);
    else if (it.anchor_type !== "table_row" && it.quote.split(/\s+/).length < 8) {
      warn(`${where} ${it.id ?? ""}: prose quote under 8 words — weak anchor`);
    }
    if (!it.section) warn(`${where} ${it.id ?? ""}: section missing`);
  }
}
for (const part of ["mechanism", "consequence", "insufficiency", "significance"]) {
  const p = m.problem?.[part];
  if (!p) { err(`problem.${part} missing (四段式 is mandatory; if the paper lacks it, keep the part with support:none and add to missing_links)`); continue; }
  checkAnchored(p, `problem.${part}`);
}
if (!Array.isArray(m.problem?.missing_links)) err("problem.missing_links must be an array (may be empty)");
for (const e of lists.mechanism_graph) {
  checkAnchored(e, "mechanism_graph");
  for (const k of ["from", "to", "relation"]) if (!e[k]) err(`mechanism_graph ${e.id}: ${k} missing`);
}
for (const a of lists.assumptions) {
  checkAnchored(a, "assumptions");
  // a contradiction is a two-passage object: anchor both sides or it is
  // narrated, not verified
  if (a.support === "conflicting" && !a.quote2) {
    err(`assumptions ${a.id}: support 'conflicting' requires quote2 anchoring the contradicting side (quote anchors the claim side)`);
  }
}
for (const x of lists["system.excluded_factors"]) {
  if (!ORIGIN.has(x.origin)) err(`system.excluded_factors ${x.id}: bad origin '${x.origin}'`);
  if (x.origin === "human") err(`system.excluded_factors ${x.id}: origin 'human' is never written by AI`);
  if (x.origin === "stated" && !x.quote) {
    err(`system.excluded_factors ${x.id}: origin 'stated' requires a quote — the paper scoping something out is a quotable act`);
  }
}
for (const k of lists.prior_work_criticism) {
  checkAnchored(k, "prior_work_criticism");
  if (!k.target) err(`prior_work_criticism ${k.id}: target missing`);
  if (k.origin !== "stated") err(`prior_work_criticism ${k.id}: origin must be 'stated' — criticisms are verbatim by definition`);
}
for (const c of [...lists.contribution_claims, ...lists.claims]) {
  checkAnchored(c, "claims");
  if (!Array.isArray(c.evidence)) err(`${c.id}: evidence must be an array (empty = no evidence, which is a finding)`);
  if (!c.support) err(`${c.id}: support verdict missing`);
}
const EVIDENCE_TYPES = new Set(["figure", "table", "text-result", "setup", "algorithm", "analysis", "theorem", "external"]);
for (const e of lists.evidence) {
  checkAnchored(e, "evidence");
  if (!EVIDENCE_TYPES.has(e.type)) err(`evidence ${e.id}: bad type '${e.type}' (${[...EVIDENCE_TYPES].join(" | ")})`);
  if (e.type === "figure" && e.verifiable !== false) {
    err(`evidence ${e.id}: type figure must set verifiable:false — figure content is not in the canonical text`);
  }
  // text-anchored types carry their content IN the quote; marking them
  // unverifiable throws away the verification they actually have
  if (e.verifiable === false && ["table", "text-result", "analysis"].includes(e.type)) {
    err(`evidence ${e.id}: type ${e.type} is verifiable in the canonical text — do not set verifiable:false`);
  }
  if (e.extraction && e.type !== "figure") {
    err(`evidence ${e.id}: extraction (read-from-figure) belongs on a figure-type item`);
  }
  if (e.extraction && !e.extraction.consistency) {
    warn(`evidence ${e.id}: figure read without extraction.consistency — the text-vs-figure check is mandatory (confirms | partial | contradicts)`);
  }
}
for (const r of lists.requirements) {
  if (r.origin !== "reconstructed") err(`requirements ${r.id}: origin must be 'reconstructed'`);
  if (!Array.isArray(r.met_by) || !r.met_by.length) err(`requirements ${r.id}: met_by empty — either find the component or mark the requirement itself as a finding`);
  if (!r.link) err(`requirements ${r.id}: link verdict missing (ok | weak-evidence | DESIGN_LINK_WEAK)`);
}

// --- referential integrity ----------------------------------------------
const evidenceIds = new Set(lists.evidence.map((e) => e.id));
const componentIds = new Set(lists.method_components.map((c) => c.id));
for (const c of [...lists.contribution_claims, ...lists.claims]) {
  for (const ref of c.evidence ?? []) if (!evidenceIds.has(ref)) err(`${c.id}: evidence ref ${ref} does not exist`);
}
const edgeIds = new Set(lists.mechanism_graph.map((e) => e.id));
for (const r of lists.requirements) {
  for (const ref of r.met_by ?? []) if (!componentIds.has(ref)) err(`${r.id}: met_by ref ${ref} does not exist`);
  // from_problem should name a mechanism_graph edge (a typo'd id used to
  // pass silently); may be a composite: 'e2+e5' or 'consequence+e6'
  const fp = (r.from_problem ?? "").trim();
  const PARTS = new Set(["mechanism", "consequence", "insufficiency", "significance"]);
  if (fp && /^\S+$/.test(fp)) {
    for (const t of fp.split("+").map((s) => s.trim()).filter(Boolean)) {
      if (!edgeIds.has(t) && !PARTS.has(t)) {
        err(`${r.id}: from_problem term '${t}' is neither a mechanism_graph edge id nor a problem part`);
      }
    }
  } else if (fp) {
    warn(`${r.id}: from_problem is free text — point it at mechanism_graph edge ids`);
  }
}
for (const q of lists.judgment_queue) {
  for (const ref of q.evidence_refs ?? []) if (!evidenceIds.has(ref)) err(`${q.id}: evidence ref ${ref} does not exist`);
  for (const ref of q.affects ?? []) if (!ids.has(ref)) err(`${q.id}: affects ref ${ref} does not exist`);
  // a hook may hang on an id-bearing entry or on one of the four problem
  // parts (which carry support verdicts but no id)
  const PROBLEM_HOOKS = new Set(["problem.mechanism", "problem.consequence", "problem.insufficiency", "problem.significance"]);
  for (const ref of q.hook_refs ?? []) {
    if (!ids.has(ref) && !PROBLEM_HOOKS.has(ref)) err(`${q.id}: hook ref ${ref} does not exist`);
  }
}
// orphan evidence: not referenced by any claim or judgment item
const referenced = new Set();
for (const c of [...lists.contribution_claims, ...lists.claims]) (c.evidence ?? []).forEach((r) => referenced.add(r));
for (const q of lists.judgment_queue) (q.evidence_refs ?? []).forEach((r) => referenced.add(r));
for (const e of lists.evidence) {
  if (!referenced.has(e.id) && e.type !== "setup") warn(`evidence ${e.id} is referenced by nothing (orphan)`);
}

// --- judgment-queue hard constraints (design §2.8) ----------------------
if (lists.judgment_queue.length > 10) err("judgment_queue over 10 items — scarcity is its entire value; demote to ledger");
for (const q of lists.judgment_queue) {
  if (!q.hook) err(`${q.id}: hook missing — a question that hangs on no structural gap does not enter the queue`);
  if (!(q.hook_refs?.length)) warn(`${q.id}: hook_refs empty — the hook is unverifiable free text; list the model ids it hangs on`);
  if (!q.if_a || !q.if_b) err(`${q.id}: decision consequences (if_a/if_b) missing — a question without consequences is pretend thinking`);
  if (!("human_answer" in q)) err(`${q.id}: human_answer field missing (null until answered)`);
  if (q.human_answer && !(q.affects?.length)) warn(`${q.id}: answered but affects[] empty — which entries did the answer re-grade?`);
}

// --- audit (design §3), only when the audit layer has run -------------
if (m.audit !== null && m.audit !== undefined) {
  const a = m.audit;
  for (const k of ["auditor", "chains_run", "discarded_unverifiable", "date", "degraded", "findings"]) {
    if (!(k in a)) err(`audit.${k} missing`);
  }
  if (Array.isArray(a.findings)) {
    for (const f of a.findings) {
      for (const k of ["source", "target_id", "issue_type", "statement", "section", "resolution"]) {
        if (!(k in f)) err(`audit finding ${f.id ?? "?"}: ${k} missing`);
      }
      // chain findings are quote-verified text; figure-recheck findings are
      // a vision judgment and cannot be, by construction
      if (f.source !== "figure-recheck" && !f.quote) {
        err(`audit finding ${f.id ?? "?"}: quote missing (only figure-recheck findings may omit it)`);
      }
      if (!["queued", "ledger-agree", "demoted-cap-overflow"].includes(f.resolution)) {
        err(`audit finding ${f.id ?? "?"}: bad resolution '${f.resolution}'`);
      }
      if (f.resolution === "queued" && !lists.judgment_queue.some((q) => q.id === f.queue_ref)) {
        err(`audit finding ${f.id ?? "?"}: resolution 'queued' but queue_ref ${f.queue_ref} not found in judgment_queue`);
      }
    }
  } else {
    err("audit.findings must be an array");
  }
}

report();

function report() {
  for (const w of warnings) console.error(`warn: ${w}`);
  for (const e of errors) console.error(`ERROR: ${e}`);
  console.error(`${errors.length} errors, ${warnings.length} warnings`);
  process.exit(errors.length ? 1 : 0);
}
