# Paraphrase stress test of document retrieval (planned 2026-12-19)

Written before any paraphrased question was run.

## Question

The retrieval choices so far (10/22 retrieval round, 11/03 table-aware sweep, 12/12 adoption of table-aware chunks + RRF top-8) were all chosen and checked on the same 30 document questions. Keyword retrieval (BM25, and so RRF) gains when a question shares words with its evidence. Does the ranking of retrievers hold when the questions share fewer words with the evidence?

## Questions

`eval/datasets/gpt4-report.v1.paraphrased.json`: the 30 document questions (doc_prose, doc_table, doc_undisclosed, mixed) reworded; web-only questions unchanged and not used. Rules are in the file's `paraphrase` field: same meaning and reference answer; names a user would type are kept; other content words found in the evidence passage are replaced.

Word overlap with the evidence quotes (share of a question's content words that appear in its quotes, generic stopwords and "gpt", "4", "report", "according" removed): **0.29 → 0.08** on average (prose 0.32 → 0.04, tables 0.30 → 0.19, undisclosed 0.31 → 0.00, mixed 0.18 → 0.07). What remains is mostly kept names (bar exam, HumanEval, MMLU, Codeforces, AP Calculus).

Approved by the project owner on 2026-12-19, before any run.

## Runs

`eval/retrieval-sweep.js --methods=vector,bm25,rrf,interleave --ks=3,5,8`, generic stopwords, on a committed clean tree, four sweeps:

| Questions | Collection |
|---|---|
| original | `4f6d1f1d` (table-aware, re-ingested 2026-12-12, production) |
| paraphrased | `4f6d1f1d` |
| original | `backup-4f6d1f1d-pre-table-aware` (the old PDFLoader chunks) |
| paraphrased | `backup-4f6d1f1d-pre-table-aware` |

Sanity checks: the two original-question sweeps must reproduce the 2026-11-03 sweeps (table-aware and baseline) for every method and k. If they don't, stop and explain before reading anything else.

## How the results will be read (set now)

Counts are of 30 questions with all evidence quotes in the top k.

1. **Drop per retriever:** original − paraphrased, for each method and k, on each collection. Plus the questions that flip each way.
2. **Lexical-overlap dependence:** if, at k = 8 on the table-aware collection, RRF drops by **at least 3 more** questions than vector does, a meaningful part of RRF's advantage over vector on this dataset depends on the questions' wording. Otherwise the advantage holds under rewording.
3. **Production check:** production (table-aware, RRF top-8) on paraphrased questions must retrieve at least as many as the old production (old chunks, vector top-5) on paraphrased questions. If it retrieves fewer, the 12/12 adoption is flagged for review. (Layer 2 only; no end-to-end run is planned here.)

## Limits

- One set of paraphrases, written by one person who had seen the passages; a different writer would word them differently.
- Layer 2 only: evidence in context, not answer quality.
- Rewording also changes the web search query in a real run; this test measures document retrieval only.
- 30 questions: a difference of 1–2 is within noise.
