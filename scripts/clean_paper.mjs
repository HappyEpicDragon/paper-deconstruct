#!/usr/bin/env node
/**
 * Produce the canonical paper.md from raw MinerU output.
 *
 * Usage: node clean_paper.mjs <raw.md> -o <paper.md>
 *
 * Discipline: DELETE-ONLY for prose. This script removes deterministic
 * noise; it never rewrites running text. Glued words, duplicated
 * sentences, and drop-cap artifacts are left untouched —
 * verify_quotes.mjs handles them at match time via textnorm.matchKey.
 * Idempotent: running on its own output yields identical bytes.
 *
 * Transforms
 *   1. drop HTML comment lines (<!-- image--> placeholders)
 *   2. trim trailing whitespace; collapse runs of blank lines to one
 *   3. compress OCR spacing inside math: `f _ { \theta }` -> `f_{\theta}`
 *   4. convert flat HTML tables (no row/colspan) to markdown tables
 *   5. unicode hygiene via textnorm.normalizeUnicode
 *
 * Self-check (aborts non-zero on failure)
 *   a. prose invariant: matchKey of input and output, with comments /
 *      tables / math stripped from both, must be identical
 *   b. table invariant: the ordered list of normalized cell texts must
 *      survive HTML -> markdown conversion unchanged
 *   c. idempotency: clean(clean(x)) === clean(x)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { matchKey, normalizeUnicode } from "./textnorm.mjs";

export const stats = { comments: 0, math: 0, tables: 0, tablesKept: 0 };

function compressMath(body) {
  // keep one space between a \command and a following letter
  // (`\in H` must not become `\inH`), remove all other whitespace
  body = body.replace(/(\\[a-zA-Z]+)\s+(?=[a-zA-Z])/g, "$1\x00");
  body = body.replace(/\s+/g, "");
  return body.replaceAll("\x00", " ");
}

function cleanMath(text) {
  const parts = text.split("$$");
  if (parts.length % 2 === 0) return text; // unbalanced $$ — leave untouched
  for (let i = 1; i < parts.length; i += 2) { // odd indices = display math
    const compressed = compressMath(parts[i]);
    if (compressed !== parts[i].trim()) stats.math += 1;
    parts[i] = "\n" + compressed + "\n";
  }
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/\$([^$]+?)\$/g, (_, body) => {
      const compressed = compressMath(body);
      if (compressed !== body.trim()) stats.math += 1;
      return "$" + compressed + "$";
    });
  }
  return parts.join("$$");
}

function htmlTableToMd(tbl) {
  if (/(?:row|col)span/i.test(tbl)) {
    stats.tablesKept += 1;
    return tbl; // not representable in markdown — keep verbatim
  }
  const rows = [...tbl.matchAll(/<tr[^>]*>(.*?)<\/tr>/gis)].map((tr) =>
    [...tr[1].matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gis)].map((c) =>
      c[1].replace(/\s+/g, " ").trim().replaceAll("|", "\\|"),
    ),
  );
  if (rows.length === 0) {
    stats.tablesKept += 1;
    return tbl;
  }
  stats.tables += 1;
  const width = Math.max(...rows.map((r) => r.length));
  const padded = rows.map((r) => r.concat(Array(width - r.length).fill("")));
  const out = [
    "| " + padded[0].join(" | ") + " |",
    "|" + "---|".repeat(width),
    ...padded.slice(1).map((r) => "| " + r.join(" | ") + " |"),
  ];
  return out.join("\n");
}

export function clean(text) {
  text = normalizeUnicode(text);
  text = text.replace(/<table.*?<\/table>/gis, htmlTableToMd);
  text = cleanMath(text);
  const lines = [];
  for (const ln of text.split("\n")) {
    const s = ln.trim();
    if (s.startsWith("<!--") && s.endsWith("-->")) {
      stats.comments += 1;
      continue;
    }
    lines.push(ln.replace(/\s+$/, ""));
  }
  text = lines.join("\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  return text.replace(/^\s+|\s+$/g, "") + "\n";
}

// ---------------------------------------------------------------- checks

export function selfCheck(raw, cleaned) {
  if (stripNonprose(raw) !== stripNonprose(cleaned)) return "prose invariant violated";
  if (tableCells(raw).join("") !== tableCells(cleaned).join("")) return "table cell invariant violated";
  if (clean(cleaned) !== cleaned) return "not idempotent";
  return null;
}

function stripNonprose(text) {
  text = text.replace(/<table.*?<\/table>/gis, " ");
  text = text
    .split("\n")
    .filter((ln) => {
      const s = ln.trim();
      if (s.startsWith("<!--") && s.endsWith("-->")) return false;
      if (s.startsWith("|")) return false;
      return true;
    })
    .join("\n");
  text = text.replace(/\$\$.*?\$\$/gs, " ");
  text = text.replace(/\$[^$]+?\$/g, " ");
  return matchKey(text);
}

function tableCells(text) {
  const cells = [];
  for (const tbl of text.matchAll(/<table.*?<\/table>/gis)) {
    for (const c of tbl[0].matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gis)) {
      cells.push(c[1]);
    }
  }
  for (const ln of text.split("\n")) {
    const s = ln.trim();
    if (s.startsWith("|") && !/^[|\s:-]+$/.test(s)) {
      for (const c of s.replace(/^\||\|$/g, "").replaceAll("\\|", "\x00").split("|")) {
        cells.push(c.replaceAll("\x00", "|"));
      }
    }
  }
  return cells.map(matchKey).filter(Boolean);
}

function main() {
  const { values, positionals } = parseArgs({
    options: { output: { type: "string", short: "o" } },
    allowPositionals: true,
  });
  if (positionals.length !== 1 || !values.output) {
    console.error("usage: node clean_paper.mjs <raw.md> -o <paper.md>");
    return 2;
  }
  const raw = readFileSync(positionals[0], "utf-8");
  const cleaned = clean(raw);

  const violation = selfCheck(raw, cleaned);
  if (violation) {
    console.error(`FAIL: ${violation} — output NOT written`);
    return 1;
  }

  writeFileSync(values.output, cleaned, "utf-8");
  const pct = (100 * (1 - cleaned.length / raw.length)).toFixed(1);
  console.error(
    `ok: ${basename(positionals[0])} (${raw.length.toLocaleString()} B) -> ` +
      `${basename(values.output)} (${cleaned.length.toLocaleString()} B, -${pct}%) | ` +
      `comments dropped: ${stats.comments}, ` +
      `math spans compressed: ${stats.math}, ` +
      `tables converted: ${stats.tables}` +
      (stats.tablesKept ? `, tables kept as HTML: ${stats.tablesKept}` : ""),
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
