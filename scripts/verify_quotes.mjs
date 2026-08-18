#!/usr/bin/env node
/**
 * The trust gate: every quote in a JSON document must be a verbatim
 * substring of the canonical text (modulo textnorm.matchKey). A quote
 * that does not match is treated as fabricated — FAIL, fix the entry.
 *
 * Usage:
 *   node verify_quotes.mjs <paper-dir>
 *       verifies <paper-dir>/paper-model.json against <paper-dir>/source/paper.md,
 *       enforcing the meta.source_hash pin first
 *   node verify_quotes.mjs --json <findings.json> --text <paper.md>
 *       generic mode for any quote-bearing JSON (e.g. audit output);
 *       no hash pin, just quote matching
 *
 * Exit codes: 0 all verified · 1 any failure or hash mismatch · 2 usage
 *
 * This turns "asking the model to be honest" into "the machine decides
 * whether it lied" — same rule for Claude's reconstruction and for the
 * auditor's findings (design §2.1, §3.5).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { findQuote } from "./textnorm.mjs";

const { values, positionals } = parseArgs({
  options: { json: { type: "string" }, text: { type: "string" } },
  allowPositionals: true,
});

let modelPath, textPath, checkPin;
if (values.json && values.text) {
  modelPath = values.json;
  textPath = values.text;
  checkPin = false;
} else if (positionals.length === 1) {
  modelPath = join(positionals[0], "paper-model.json");
  textPath = join(positionals[0], "source", "paper.md");
  checkPin = true;
} else {
  console.error("usage: node verify_quotes.mjs <paper-dir> | --json <file> --text <paper.md>");
  process.exit(2);
}

const doc = JSON.parse(readFileSync(modelPath, "utf-8"));
const text = readFileSync(textPath, "utf-8");

if (checkPin) {
  const hash = createHash("sha256").update(text).digest("hex");
  const pinned = (doc.meta?.source_hash || "").match(/sha256:([0-9a-f]+)/)?.[1];
  if (!pinned) {
    console.error(`FAIL: meta.source_hash missing. Pin the canonical text by adding to meta:\n  "source_hash": "sha256:${hash.slice(0, 16)}"`);
    process.exit(1);
  }
  if (!hash.startsWith(pinned)) {
    console.error(`FAIL: source_hash mismatch — quotes are anchored to a DIFFERENT canonical text.`);
    console.error(`  pinned:  sha256:${pinned}`);
    console.error(`  current: sha256:${hash.slice(0, Math.max(pinned.length, 16))}`);
    console.error(`  This is a migration, not a quote problem: re-verify every quote against the new text, fix the ones that moved, then update the pin.`);
    process.exit(1);
  }
}

let pass = 0;
const fails = [];
(function walk(node, path) {
  if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${path}[${i}]`)); return; }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if ((k === "quote" || k === "quote2") && typeof v === "string") {
        if (findQuote(v, text)) pass++;
        else fails.push({ id: node.id ?? path, key: k, quote: v });
      } else walk(v, `${path}.${k}`);
    }
  }
})(doc, "$");

for (const f of fails) {
  console.error(`FAIL  ${f.id} (${f.key}): "${f.quote.slice(0, 80)}${f.quote.length > 80 ? "…" : ""}"`);
}
console.error(`${pass} verified, ${fails.length} failed${checkPin ? " | source_hash pin ✓" : ""}`);
process.exit(fails.length ? 1 : 0);
