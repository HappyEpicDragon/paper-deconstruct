#!/usr/bin/env node
/**
 * Layer 1: acquire the canonical text (and, in full mode, figures/pages).
 *
 * Usage:
 *   node convert_paper.mjs <input.pdf|input.md> -o <paper-dir> [--mode full|triage]
 *
 * Produces the design-doc source layout under <paper-dir>/source/:
 *   original.pdf   copy of the input PDF
 *   paper.raw.md   raw MinerU markdown (traceability)
 *   paper.md       canonical cleaned text — ground truth for ALL quotes
 *   content.json   MinerU block list with page_idx/bbox   (full mode only)
 *   images/        extracted figures                       (full mode only)
 *
 * Modes (maps onto the skill's triage/full split):
 *   full   (default) mineru-open-api `extract` — needs an API token
 *          (`mineru-open-api auth`); preserves figures and page indices.
 *   triage mineru-open-api `flash-extract` — no auth; markdown only,
 *          NO figures, NO page info.
 *
 * Degradation discipline: if full-mode extract fails, this script falls
 * back to flash-extract but prints a loud CONVERT DEGRADED warning and
 * records {"degraded": true} in source/convert-meta.json — never
 * silently. Figure-based evidence is unverifiable in degraded output.
 *
 * A .md/.txt input skips MinerU entirely (user-supplied text) and is
 * cleaned directly. External tool: mineru-open-api (npm) — documents are
 * sent to mineru.net for processing; keep that in mind for unpublished
 * or confidential manuscripts.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { parseArgs } from "node:util";
import { clean, selfCheck } from "./clean_paper.mjs";

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

function runMineru(args, timeoutSec) {
  const res = spawnSync("mineru-open-api", args, {
    encoding: "utf-8",
    timeout: timeoutSec * 1000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return res;
}

function writeCanonical(rawMd, srcDir) {
  const cleaned = clean(rawMd);
  const violation = selfCheck(rawMd, cleaned);
  if (violation) fail(`clean self-check: ${violation} — canonical text NOT written`);
  writeFileSync(join(srcDir, "paper.raw.md"), rawMd, "utf-8");
  writeFileSync(join(srcDir, "paper.md"), cleaned, "utf-8");
  return cleaned.length;
}

function main() {
  const { values, positionals } = parseArgs({
    options: {
      output: { type: "string", short: "o" },
      mode: { type: "string", default: "full" },
      language: { type: "string", default: "en" },
    },
    allowPositionals: true,
  });
  const input = positionals[0];
  if (!input || !values.output || !["full", "triage"].includes(values.mode)) {
    console.error(
      "usage: node convert_paper.mjs <input.pdf|input.md> -o <paper-dir> [--mode full|triage]",
    );
    return 2;
  }
  if (!existsSync(input)) fail(`input not found: ${input}`);
  const srcDir = join(values.output, "source");
  mkdirSync(srcDir, { recursive: true });

  const meta = {
    input: basename(input),
    mode: values.mode,
    tool: null,
    degraded: false,
    date: new Date().toISOString().slice(0, 10),
  };

  const ext = extname(input).toLowerCase();
  if (ext === ".md" || ext === ".txt") {
    // user-supplied text: no MinerU, no PDF
    meta.tool = "user-supplied-text";
    const bytes = writeCanonical(readFileSync(input, "utf-8"), srcDir);
    finish(meta, srcDir, bytes);
    return 0;
  }

  copyFileSync(input, join(srcDir, "original.pdf"));
  const check = spawnSync("mineru-open-api", ["--version"], { encoding: "utf-8" });
  if (check.error) {
    fail("mineru-open-api CLI not found. Install: npm i -g mineru-open-api");
  }

  let rawMd = null;
  if (values.mode === "full") {
    const tmp = mkdtempSync(join(tmpdir(), "mineru-"));
    const res = runMineru(
      ["extract", input, "--language", values.language, "-f", "md,json", "-o", tmp],
      600,
    );
    const stem = basename(input, extname(input));
    const mdPath = join(tmp, `${stem}.md`);
    if (res.status === 0 && existsSync(mdPath)) {
      meta.tool = "mineru-open-api extract";
      rawMd = readFileSync(mdPath, "utf-8");
      const jsonPath = join(tmp, `${stem}.json`);
      if (existsSync(jsonPath)) copyFileSync(jsonPath, join(srcDir, "content.json"));
      const imgSrc = join(tmp, "images");
      if (existsSync(imgSrc)) {
        const imgDst = join(srcDir, "images");
        mkdirSync(imgDst, { recursive: true });
        // copy, not rename: os tmpdir and the output dir may be on
        // different filesystems (rename would throw EXDEV after the
        // paid MinerU extraction already succeeded)
        for (const f of readdirSync(imgSrc)) copyFileSync(join(imgSrc, f), join(imgDst, f));
      }
    } else {
      console.error("⚠ CONVERT DEGRADED");
      console.error("  full-mode extract failed; falling back to flash-extract.");
      console.error("  Consequences: NO figures, NO page indices — figure-based");
      console.error("  evidence in this paper will be UNVERIFIABLE.");
      console.error(`  Cause: ${(res.stderr || res.error?.message || "unknown").toString().trim().split("\n").at(-1)}`);
      console.error("  Fix: run `mineru-open-api auth` with a token from https://mineru.net/apiManage/token");
      meta.degraded = true;
    }
    rmSync(tmp, { recursive: true, force: true });
  }

  if (rawMd === null) {
    // triage mode, or degraded fallback from full mode
    const out = execFileSync(
      "mineru-open-api",
      ["flash-extract", input, "--language", values.language],
      { encoding: "utf-8", timeout: 600 * 1000, maxBuffer: 64 * 1024 * 1024 },
    );
    meta.tool = meta.degraded ? "mineru-open-api flash-extract (fallback)" : "mineru-open-api flash-extract";
    rawMd = out;
  }

  const bytes = writeCanonical(rawMd, srcDir);
  finish(meta, srcDir, bytes);
  return 0;
}

function finish(meta, srcDir, bytes) {
  writeFileSync(join(srcDir, "convert-meta.json"), JSON.stringify(meta, null, 2) + "\n", "utf-8");
  const assets = [
    existsSync(join(srcDir, "content.json")) ? "content.json(page_idx)" : null,
    existsSync(join(srcDir, "images")) ? `images/(${readdirSync(join(srcDir, "images")).length})` : null,
  ].filter(Boolean).join(", ");
  console.error(
    `ok: ${meta.tool}${meta.degraded ? " [DEGRADED]" : ""} -> ${srcDir}/paper.md (${bytes.toLocaleString()} B)` +
      (assets ? ` | assets: ${assets}` : ""),
  );
}

process.exit(main());
