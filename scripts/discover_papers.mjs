#!/usr/bin/env node
/**
 * Discovery layer: given a directory, find the PDFs in it and report,
 * for each, the deterministic output directory (a sibling subdirectory
 * next to the PDF, inside the same directory the user pointed at — this
 * keeps a paper's whole deliverable self-contained next to its source)
 * and how far along that paper already is.
 *
 * Usage: node discover_papers.mjs <dir>
 *   -> JSON array to stdout: [{ pdf, slug, outDir, status, note? }, ...]
 *
 * status:
 *   new            no output dir yet
 *   triage-done    paper-model.json exists, mode triage (no full run yet)
 *   full-no-audit  paper-model.json exists, mode full, audit still null
 *   complete       paper-model.json exists, mode full, audit non-null
 *   error          paper-model.json exists but doesn't parse
 *
 * Only top-level *.pdf files are considered (not recursive) — this is
 * what keeps a second run from rediscovering source/original.pdf as a
 * new paper to process. "original.pdf" itself is skipped outright as an
 * extra guard against pointing this at an output dir by mistake.
 *
 * Slug collisions (two different PDFs whose filenames slugify to the
 * same string) are resolved deterministically by comparing against
 * source/convert-meta.json's recorded input filename, not by guessing —
 * the first PDF (alphabetical) keeps the bare slug, later ones get -2,
 * -3, ... suffixes. This never renames an already-processed sibling.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";

function slugify(stem) {
  const words = stem.split(/[^a-zA-Z0-9]+/).filter(Boolean).slice(0, 6);
  let slug = words.join("-").toLowerCase();
  if (slug.length > 60) slug = slug.slice(0, 60).replace(/-[^-]*$/, "");
  return slug || "paper";
}

function statusOf(outDir) {
  const modelPath = join(outDir, "paper-model.json");
  if (!existsSync(modelPath)) return { status: "new" };
  let m;
  try {
    m = JSON.parse(readFileSync(modelPath, "utf-8"));
  } catch (e) {
    return { status: "error", note: `paper-model.json did not parse: ${e.message}` };
  }
  if (m.meta?.mode === "triage") return { status: "triage-done" };
  if (m.meta?.mode === "full") return { status: m.audit ? "complete" : "full-no-audit" };
  return { status: "error", note: "paper-model.json has no recognizable meta.mode" };
}

function originalInputOf(outDir) {
  const p = join(outDir, "source", "convert-meta.json");
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf-8")).input ?? null;
  } catch {
    return null;
  }
}

function main() {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node discover_papers.mjs <dir>");
    process.exit(2);
  }
  const pdfs = readdirSync(dir)
    .filter((f) => extname(f).toLowerCase() === ".pdf" && f !== "original.pdf")
    .sort();

  // a candidate slug is free for THIS pdf if no earlier pdf in this same
  // run claimed it, AND it isn't a pre-existing output dir that belongs
  // (per its own convert-meta.json) to a DIFFERENT pdf from a past run
  const claimedThisRun = new Set();
  function isFree(candidate, pdf) {
    if (claimedThisRun.has(candidate)) return false;
    const owner = originalInputOf(join(dir, candidate));
    return !owner || owner === pdf;
  }
  function pickSlug(base, pdf) {
    if (isFree(base, pdf)) return base;
    let n = 2;
    while (!isFree(`${base}-${n}`, pdf)) n++;
    return `${base}-${n}`;
  }

  const results = [];
  for (const pdf of pdfs) {
    const stem = pdf.slice(0, -extname(pdf).length);
    const slug = pickSlug(slugify(stem), pdf);
    claimedThisRun.add(slug);
    const outDir = join(dir, slug);
    const st = statusOf(outDir);
    results.push({ pdf: join(dir, pdf), slug, outDir, ...st });
  }
  console.log(JSON.stringify(results, null, 2));
}

main();
