// Table captions and column headers added to table chunks (lib/pdf-tables.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { Document } from "@langchain/core/documents";
import { tableAwareFromEnv, tableHeaders, withTableHeaders } from "../lib/pdf-tables.js";

const page = (n, text) => new Document({ pageContent: text, metadata: { loc: { pageNumber: n } } });
const chunk = (n, text) => new Document({ pageContent: text, metadata: { loc: { pageNumber: n }, source: "x.pdf" } });

test("tableHeaders: first sentence of each caption plus the first row of cells", () => {
  const headers = tableHeaders([
    page(5, "Exam | GPT-4 | GPT-3.5\nAP Calculus BC | 4 (43rd - 59th) | 1 (0th - 7th)\nTable 1. GPT performance on exams.  In each case we simulate"),
    page(6, "Prose only, no table here."),
    page(7, "Table 2.Performance on benchmarks. More text\nMMLU | 86.4% | 70.0%"),
  ]);
  assert.equal(headers.get(5), "[Table 1. GPT performance on exams. Columns: Exam | GPT-4 | GPT-3.5]");
  assert.equal(headers.has(6), false);
  assert.equal(headers.get(7), "[Table 2. Performance on benchmarks. Columns: MMLU | 86.4% | 70.0%]");
});

test("tableHeaders: a caption without cells has no column list", () => {
  assert.equal(tableHeaders([page(9, "Table 3.Example prompt. Rest")]).get(9), "[Table 3. Example prompt.]");
});

test("withTableHeaders: only chunks with cells on a captioned page get the header", () => {
  const headers = new Map([[5, "[Table 1. Exams.]"]]);
  const [cells, prose, otherPage] = withTableHeaders(
    [chunk(5, "AP Calculus BC | 4 | 1"), chunk(5, "Plain prose on the table page."), chunk(6, "a | b")],
    headers
  );
  assert.equal(cells.pageContent, "[Table 1. Exams.]\nAP Calculus BC | 4 | 1");
  assert.deepEqual(cells.metadata, { loc: { pageNumber: 5 }, source: "x.pdf" });
  assert.equal(prose.pageContent, "Plain prose on the table page.");
  assert.equal(otherPage.pageContent, "a | b");
});

test("tableAwareFromEnv: on by default; only PDF_TABLE_AWARE=false turns it off", () => {
  const saved = process.env.PDF_TABLE_AWARE;
  try {
    delete process.env.PDF_TABLE_AWARE;
    assert.equal(tableAwareFromEnv(), true);
    process.env.PDF_TABLE_AWARE = "true";
    assert.equal(tableAwareFromEnv(), true);
    process.env.PDF_TABLE_AWARE = "false";
    assert.equal(tableAwareFromEnv(), false);
  } finally {
    if (saved === undefined) delete process.env.PDF_TABLE_AWARE;
    else process.env.PDF_TABLE_AWARE = saved;
  }
});
