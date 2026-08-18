/**
 * Shared text normalization for quote anchoring.
 *
 * Single source of truth for BOTH clean_paper.mjs (canonical text
 * production) and verify_quotes.mjs (quote verification). If the two
 * ever normalize differently, legitimate quotes will spuriously FAIL —
 * never fork this logic.
 *
 * Matching philosophy: OCR output (MinerU on two-column PDFs) glues
 * words together ("advancedcommunication"), breaks words across lines
 * with hyphens, and mixes unicode punctuation variants. We therefore
 * match on an aggressive key: unicode-folded, lowercased, all hyphens
 * and ALL whitespace removed. Both the quote and the paper text go
 * through the same transform, so these artifacts cancel out.
 *
 * Zero-dependency discipline: node: builtins only, no package.json.
 */

// invisible characters deleted outright
const ZERO_WIDTH = /[­​‌‍﻿]/g;

const PUNCT_MAP = {
  "‘": "'", "’": "'",   // curly single quotes
  "“": '"', "”": '"',   // curly double quotes
  "–": "-", "—": "-",   // en/em dash
  "−": "-",                  // minus sign
  " ": " ",                  // non-breaking space
};
const PUNCT_RE = /[‘’“”–—− ]/g;

/**
 * Conservative, content-preserving unicode hygiene (safe for the
 * canonical text itself): NFKC folds ligatures (ﬁ→fi) and fullwidth
 * forms; invisible characters are dropped; punctuation variants map to
 * their ASCII equivalents.
 */
export function normalizeUnicode(s) {
  s = s.normalize("NFKC");
  s = s.replace(ZERO_WIDTH, "");
  s = s.replace(PUNCT_RE, (ch) => PUNCT_MAP[ch]);
  return s;
}

/**
 * Aggressive form used only for substring matching, never stored:
 * normalizeUnicode + lowercase + strip all hyphens and whitespace.
 */
export function matchKey(s) {
  s = normalizeUnicode(s).toLowerCase();
  return s.replace(/[-\s]+/g, "");
}

/** True iff `quote` appears verbatim in `text` modulo matchKey normalization. */
export function findQuote(quote, text) {
  return matchKey(text).includes(matchKey(quote));
}
