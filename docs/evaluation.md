# Evaluation

How the QA agent is measured, and every result so far. The README has the summary.

**Dataset:** [server/eval/datasets/gpt4-report.v1.json](../server/eval/datasets/gpt4-report.v1.json), 35 questions about the GPT-4 Technical Report, reviewed and approved by hand. Each document question has gold pages and a verbatim evidence quote; `npm run eval:validate --prefix server` checks every quote against the PDF.

| Category | Questions | Where the answer is |
|---|---|---|
| `doc_prose` | 13 | the report's text |
| `doc_table` | 8 | a table in the report (columns come out glued together) |
| `doc_undisclosed` | 4 | the report says it withholds this (model size, hardware, compute, data) |
| `web` | 5 | only on the web (after March 2023) |
| `mixed` | 5 | one part in the report, one part on the web |

## Three questions, measured separately

1. **End-to-end:** with the evidence the system actually retrieves, does the answer match the reference?
2. **Retrieval:** was the gold evidence in that context at all?
3. **Generator:** with the gold evidence guaranteed present, does the model answer correctly?

How it's measured, from `server/`:

1. **Capture** every question's prompts once ([eval/capture-contexts.js](../server/eval/capture-contexts.js)). This runs the production `prepareContext` with real retrieval and one real search, then builds an **oracle** variant: chunks containing each evidence quote replace the lowest-ranked retrieved chunks, and a reviewed excerpt ([web-evidence file](../server/eval/datasets/gpt4-report.v1.web-evidence.json)) replaces the lowest-ranked web result. Raw SerpAPI metadata is kept; the output is git-ignored because it contains report text.
2. **Replay** the frozen prompts to the model ([eval/replay-contexts.js](../server/eval/replay-contexts.js)). Each prompt must match its recorded SHA-1, and nothing is retrieved or searched again.
3. **Grade blind** by hand ([eval/make-replay-sheet.js](../server/eval/make-replay-sheet.js)): `correct` (correct / partial / incorrect / abstained) and `grounded` (every claim supported by the sources shown; a true fact from the model's memory counts as ungrounded).
4. **Score** ([eval/score-replay.js](../server/eval/score-replay.js)). The headline metric is **grounded-correct**: correct and grounded.

```bash
node eval/capture-contexts.js --documentId=<id>
```
```bash
node eval/replay-contexts.js --frozen=eval/frozen/contexts-<ts>.json
```
```bash
node eval/score-replay.js --sheet=eval/frozen/labels/replay-<run>.csv
```

## Results (2026-10-21, hybrid mode)

Qwen3-8B Q4_K_M on Ollama 0.33.2 (MacBook M3 Pro 18 GB), Qwen3-Embedding-0.6B, top-5 chunks, 500-character chunks. One capture, one run, 56 answers graded by one person. Results: [replay](../server/results/replay-2026-10-21T10-55-01-709Z.json), [scores](../server/results/replay-score-2026-10-21T10-55-01-709Z.json), [labels](../server/eval/labels/replay-2026-10-21T10-55-01-709Z.labels.json).

| Layer | Result |
|---|---|
| **1. End-to-end** (retrieved evidence) | **20/35 grounded-correct** (21/35 correct) |
| **2. Retrieval** (gold evidence in the retrieved context) | 18/35 sufficient, 1 partial, 16 missing; document evidence 17/30, web evidence 4/10 |
| **3. Generator** (gold evidence present) | **26/35 grounded-correct** (29/35 correct) |

| Category | End-to-end | With gold evidence |
|---|---|---|
| `doc_prose` (13) | 10 | 11 |
| `doc_table` (8) | 4 | **8** |
| `doc_undisclosed` (4) | 3 | 2 |
| `web` (5) | 1 | 2 |
| `mixed` (5) | 2 | 3 |

**Per question:** 19 work end to end. **7 fail because of retrieval** (P10, T03, T04, T05, T06, W04, M03): wrong with the retrieved evidence, grounded-correct with the gold evidence. **8 fail even with the gold evidence** (P01, P06, U01, W01, W02, W03, M04, M05), and in 1 the extra evidence made the answer worse (U03).

What this shows:
- **Retrieval is the larger bottleneck.** Every evidence quote is stored in Chroma; the failures are ranking (the right chunk isn't in the top 5), not ingestion. Table questions go from 4/8 to 8/8 with the right chunk.
- **The model's failures are mostly source conflicts:** stating an unofficial web figure as fact even with the report's "not disclosed" sentence in context (U01), picking the wrong date when sources disagree (W01, W02), attributing a web figure to the report (M05), or adding unsupported claims (W03, U03).
- **With evidence missing, Qwen abstained correctly on P10, T03 and T04**, but used misleading numbers instead of abstaining when the context offered them (T05, T06, W04).
- **Latency:** generation P50 5.9 s, P95 8.5 s on retrieved contexts; about 1.2k input tokens per question. Searches that succeeded took P50 0.75 s; 2 of 35 timed out against the 3 s per-attempt limit.

Caveats:
- **The layer-2 check is strict:** it only counts the chunk holding the dataset's evidence quote. Four questions it calls "missing" were answered correctly and grounded from other chunks (P02, U02, U04, M01), so usable evidence is closer to 22/35.
- **The oracle adds the gold evidence but leaves the other sources in place**, so layer 3 measures the model with gold evidence among noise.
- **One grader, n = 35, one run.** A few labels are judgement calls (noted per answer in the labels file).
- **No other model has been measured on these contexts**, so these results don't say how much a stronger model would help.
- **The rubric was clarified afterwards** ([labels README](../server/eval/labels/README.md), `e9cfa7e`): a missing number makes an answer partial. Re-graded under it, the same 35 answers score **16/35** grounded-correct ([labels](../server/eval/labels/regrade-2026-10-21T10-55-01-709Z-vs-2026-10-22T23-23-42-097Z.labels.json)); the first labels are kept unchanged. Compare later runs with 16, not 20.

## Retrieval round (2026-10-22)

Layer 2 first, with no grading needed: share of the 30 document questions whose evidence chunk is in the context ([sweep](../server/results/retrieval-sweep-2026-10-22T10-05-24-622Z.json), [eval/retrieval-sweep.js](../server/eval/retrieval-sweep.js)):

| Retriever | k = 5 | k = 8 |
|---|---|---|
| Vector (production) | 17 | 20 (flat up to k = 20) |
| BM25 | 20 | 21 |
| Reciprocal rank fusion | 19 | 20 |
| Interleave vector + BM25 | 21 | 24 |
| **Vector top-5 + BM25 top-3** (the candidate) | | **23** |

The candidate keeps the production chunks and adds BM25's best three. It was captured and replayed end to end ([replay](../server/results/replay-2026-10-22T23-23-42-097Z.json), [comparison](../server/results/compare-2026-10-21-vs-2026-10-22-vector5-bm25-3.txt)). A determinism check re-ran 5 baseline prompts and reproduced all 5 answers exactly.

The decision rule, set before the run: adopt only with net ≥ +2 grounded-correct and ≤ 1 regression.
- **First grading:** 20 → 19, net −1, not adopted.
- **Independent re-grade of both sides under the clarified rubric:** 16 → **19**, gaining P10, T03, U04 and M01 and losing U03. Net +3, so the rule is met.
- **Still not shipped:** on T04 the baseline abstained, but the candidate's extra chunk (p. 28, Table 8: base vs post-RLHF model on multiple-choice questions) led it to report 66.7% and 57.8% as AP Calculus results. A fabrication is worse than an abstention, so the change waits for a precision fix (table-aware chunks or a reranker).
- **Five questions miss with every retriever** (P06, T04, T06, U01, U03).

## SGLang on a consumer GPU (2026-10-24)

Same frozen prompts, served by SGLang 0.5.21 with `Qwen/Qwen3-8B-FP8` (revision `220b46e`) on an RTX 4070 Ti SUPER 16 GB under WSL2. The app stays on the Mac and reaches the GPU through an SSH tunnel; the round trip is about 7–9 ms.

**Quality parity:** the 35 retrieved prompts of the 2026-10-21 capture were replayed and graded blind under the clarified rubric ([replay](../server/results/replay-2026-10-24T08-59-50-394Z.json), [scores](../server/results/replay-score-2026-10-24T08-59-50-394Z.json)). The result is **15/35 grounded-correct**, against 16/35 for the Mac's Q4_K_M answers re-graded under the same rubric.
- **34 of 35 questions get the same outcome.** P13 is the exception: the FP8 model added a web claim its cited snippet doesn't support.
- **Only 4 of 35 answers are word-for-word identical**, so the two quantizations write differently but are right or wrong on the same questions.

**Load test** ([eval/bench-runtime.js](../server/eval/bench-runtime.js), results with the radix cache [on](../server/results/bench-sglang-radix-on-2026-10-24T09-40-43-086Z.json) and [off](../server/results/bench-sglang-radix-off-2026-10-24T09-45-33-936Z.json)):
- **Workload:** the 35 retrieved prompts, about 1.2k tokens each, `max_tokens` 1,024, answers about 70 tokens at the median.
- **Method:** a closed loop of c clients, 2 passes per level, with the prefix cache flushed before each pass. 700 requests, 0 errors.

| Concurrency | TTFT p50 / p95 | TPOT p50 | Requests/s | Output tokens/s |
|---|---|---|---|---|
| 1 | 139 / 198 ms | 17 ms | 0.69 | 52 |
| 2 | 166 / 236 ms | 18 ms | 1.33 | 99 |
| 4 | 176 / 543 ms | 21 ms | 2.27 | 166 |
| 8 | 221 / 856 ms | 28 ms | 3.24 | 241 |
| 16 | 2,069 / 3,837 ms | 29 ms | 3.43 | 262 |

(Radix cache on. TTFT is time to first token; TPOT is time per output token after the first.)

What this shows:
- **Throughput saturates at about 8 concurrent requests.** From c = 8 to 16, throughput grows 6% while TTFT grows almost 10×.
  - The server never ran more than 9 requests at once, and KV use peaked at 69%. SGLang reserves decode room for each request's `max_tokens` (1,024) before admitting it, so the rest queue.
  - **Lowering the cap to 256 tokens** (no answer here is longer than 140) let the server run 12–14 requests at once, with KV use peaking at 90% ([results](../server/results/bench-sglang-radix-on-max256-2026-10-25T05-22-55-828Z.json)).
    - At c = 16: TTFT p50 2,069 → 925 ms, p95 3,837 → 2,754 ms, requests/s 3.43 → 4.02.
    - The cost is TPOT 29 → 35 ms, because batches are bigger.
    - At c ≤ 8 nothing changed, because nothing queued.
    - The production cap stays at 1,024. A lower one would need a measured answer-length distribution and a policy for cut-off answers.
- **The radix cache helps a little, because little is shared.** Only the system message is common to all prompts: 16.6% of prompt tokens came from the cache.
  - TTFT p50 drops 8–24% (c = 1: 164 → 139 ms; c = 8: 292 → 221 ms; c = 16: 2,587 → 2,069 ms).
  - Requests/s rise 3–8% (c = 16: 3.17 → 3.43).
- **Greedy output is not batch-invariant.** At c = 1 every answer repeated exactly across passes (35/35); at c = 8–16, only 19–27 of 35 did.
  - Prefix-cache state and the server's own configuration also change outputs, so the graded SGLang answers are one sample.
  - SGLang has an `--enable-deterministic-inference` mode; its cost hasn't been measured.

Server workarounds needed on this setup:
- **FlashInfer's kernels fail to compile** (the CUDA headers bundled with PyTorch's CUDA 13 wheels don't match), so the runs use `--attention-backend triton --sampling-backend pytorch`.
- **`CUDA_HOME` must point at the pip-installed CUDA** (`site-packages/nvidia/cu13`), with the venv's `bin` on `PATH`, plus `lib64` and `libcudart.so` symlinks there.
- **Tunnel to `127.0.0.1`, not `localhost`.** On Windows, `localhost` resolves to `::1` and misses WSL's port forwarding.
- **Don't use `/health` to measure latency:** it runs a test generation and takes about 1 s.

These numbers come from one GPU, one model and one run per setting: treat them as directional. Don't compare them with the Mac/Ollama latencies above, because hardware, quantization, runtime and batching all differ.

## Search API comparison: SerpAPI vs Querit (2026-10-26)

The same 35 questions with two search APIs behind the same provider contract ([server/search/serpapi.js](../server/search/serpapi.js), [server/search/querit.js](../server/search/querit.js)).

**Setup:**
- Both providers were captured within the same hour, so day-to-day result drift doesn't favour either.
- The document part of every prompt is byte-identical across arms (35/35), so only the web results differ.
- The decision rules were written and committed before any answer existed ([plan](../server/results/search-compare-2026-10-26.plan.md)).
- Answers were replayed on SGLang (Qwen3-8B-FP8) and graded blind in one 105-row sheet, with the arm only in the key.

The three arms:
- `serpapi@500`: production settings.
- `querit@500`: the same settings with Querit.
- `querit@1500`: Querit with a 1,500-character snippet cap. It was rebuilt from the same recorded responses, with no new searches. Rebuilding at 500 reproduces `querit@500` exactly.

**Search only** ([numbers](../server/results/search-compare-2026-10-26.json)), 5 results per question:

| | SerpAPI | Querit |
|---|---|---|
| Searches succeeded on the first attempt | 35/35 | 35/35 |
| Web evidence present (10 web and mixed questions) | 5/10 | 6/10 (500-char cap) |
| Latency per search, P50 / P95 | **756 / 1,139 ms** | 995 / 1,210 ms (fresh queries) |
| Snippet length, median | 145 chars | 1,584 chars (172 of 175 hit the 500 cap) |
| Results from social, forum or video sites | 38/175 | 0/175 |
| Results from openai.com or arXiv | 32/175 | 44/175 |
| Price per 1,000 searches (checked 2026-10-26) | $25 (1k/month plan) to $10 (15k); $3.75 at 1M | **$4** pay-as-you-go |

The two providers return very different pages: only 15 of 175 results appear in both top-5 lists.

**Answers** ([scores](../server/results/arms-score-search-2026-10-26.json), [labels](../server/eval/labels/arms-search-2026-10-26.labels.json)):

| Arm | Grounded-correct | Web + mixed (10) | Ungrounded | Median input tokens | Median generation |
|---|---|---|---|---|---|
| `serpapi@500` | 17/35 | 2/10 | 7 | 1,183 | 1,572 ms |
| `querit@500` | 18/35 | 3/10 | 3 | 1,772 | 1,431 ms |
| `querit@1500` | **21/35** | **5/10** | 5 | 2,845 | 1,467 ms |

The pre-set rule is net ≥ +2 grounded-correct with ≤ 1 regression.

- **Provider, `querit@500` vs `serpapi@500`: no measurable difference.** Net +1: 6 gained, 5 lost.
  - Querit won where SerpAPI's pages misled or fell short. On W01, SerpAPI's sources mixed a September 2024 update into the release date. On W02 and T05, Querit's results carried the exact date and both MMLU scores.
  - It lost on two transfers. U02 presented inference VRAM estimates as training hardware, and W04 gave another arXiv paper's ID.
- **Snippet cap, `querit@1500` vs `querit@500`: the rule is met.** Net +3, with no losses (M01, U02, W03). In each case the longer passage carried the missing fact or the qualifier that kept the answer grounded.
  - The cost is +60% input tokens (about 1,070 per question). Generation time on the 4070 was unchanged.
- **Exploratory, not pre-set:** `querit@1500` vs `serpapi@500` is net +4 (7 gained, 3 lost). This changes the provider and the cap together, so it compares the best measured configuration of each.

What this shows:
- **At equal settings the two providers answer equally well on this workload.** Querit is cheaper at small and medium volume, has a cleaner source mix, and is about 240 ms slower at the median.
- **Provider-specific tuning mattered more than the provider.** A snippet cap sized for SerpAPI's short snippets was cutting off Querit's passages.
- **Querit's `page_age` needs care.** Many timestamps are `T16:00:00Z`, which is midnight in UTC+8, so a UTC calendar date can be a day early. In W04 the answer took `2024-03-03` from page metadata for a version posted on March 4, 2024. Values can also be last-modified times rather than publication dates. The adapter passes them through unchanged.
- **Integration details found by testing against the live API:**
  - success bodies carry `error_code: 200`, which the official SDK never checks;
  - some snippets contain raw HTML, which the adapter turns into text;
  - repeated queries are served from a cache in about 48 ms, so latency must be measured on fresh queries.
- **What no search API fixed:** in every arm the model sometimes moved a figure to the wrong model or snapshot (T03, T06), or credited a web figure to the report (M05). These are the generation failures diagnosed in Step 4.

Limits: n = 35 (10 need the web), one capture day, one grader, one run per arm. Blinding hides the arm labels but not the sources, whose style can hint at the arm.

## Table-aware ingestion (2026-11-03, end to end 2026-12-12)

**Why:** T04 blocked the 2026-10-22 candidate. The cause turned out to be PDF extraction. `PDFLoader` glues text items on the same line together, so a table row reads `AP Calculus BC4 (43rd - 59th)4 ...`. A chunk cut from a table also loses its caption and column names, so the model can't tell which model or column a number belongs to.

**Change** ([server/lib/pdf-tables.js](../server/lib/pdf-tables.js), `4827547`, behind `PDF_TABLE_AWARE`, **off by default**):
- Items on a line that are more than 11 pt apart are joined with ` | `.
- Chunks that contain table cells get their page's table caption and first row as a header.
- The eval's evidence matching now ignores `|` as well as whitespace, so the dataset's quotes match chunks from either loader. All 35 still resolve.

**Layer 2** (document evidence in context, of 30; [baseline sweep](../server/results/retrieval-sweep-2026-11-03T08-52-06-455Z.json), [table-aware sweep](../server/results/retrieval-sweep-2026-11-03T08-52-08-846Z.json), both run at `4827547`). The baseline collection `4f6d1f1d` has 682 chunks; the table-aware collection `2f0a88f4` has 686.

| Retriever | k = 3 | k = 5 | k = 8 | Tables (of 8) at k = 8 |
|---|---|---|---|---|
| Vector (production) | 15 → 17 | 17 → 19 | 20 → 21 | 5 → 7 |
| BM25 | 17 → 20 | 19 → 20 | 21 → 24 | 3 → 6 |
| **RRF** (vector + BM25 top-50, c = 60) | 16 → 20 | 19 → 22 | **20 → 25** | 4 → 7 |
| Interleave | 17 → 19 | 20 → 22 | 23 → 24 | 5 → 6 |

- **Vector top-5:** gains T03, T04 and M01; loses P03 (its evidence chunk moved from rank 5 to 6).
- **RRF top-8:** gains P10, T03, T04, T05 and M04, with **no losses**. T04's evidence goes from not retrieved to rank 1.
- **The baseline reproduces** vector k5 17 / k8 20 from 2026-10-22. BM25 and interleave are 1 lower than on 2026-10-22, because this sweep uses BM25's generic stopword list (the default since `3de3692`). The 2026-10-22 sweep also dropped "according" and "report", a list tuned to this dataset's phrasing.

**End to end (2026-12-12): meets the pre-set rule.** The plan and decision rules were committed before any answer existed ([plan](../server/results/table-rrf-2026-11-03.plan.md), `8e80679`):
- **Arms:** `baseline` (vector top-5, the `querit@1500` capture) vs `table-rrf8` (table-aware chunks, RRF top-8, captured with `--web-from` the baseline capture so the web results are byte-identical).
- **Replay:** both arms on SGLang (RTX 4070 Ti SUPER, Qwen3-8B-FP8) in one server session, at `209ddd1` with a clean tree; 35/35 answers each, 0 errors, every prompt SHA-1 verified ([baseline](../server/results/replay-2026-12-12-baseline.json), [table-rrf8](../server/results/replay-2026-12-12-table-rrf8.json), `b63dd09`).
- **Grading:** one blind, shuffled 70-row sheet, graded by the user before the key was opened. The sheet was graded as 1/0; for scoring, 1 → correct / grounded yes and 0 → incorrect / no. Grounded-correct is unaffected, but partial and abstained were not used in this round.
- **Adopt `table-rrf8` only if** net ≥ +2 grounded-correct, ≤ 1 regression, and T04 isn't answered with figures that aren't AP Calculus BC results.

| Arm | Grounded-correct | Web + mixed (of 10) | Correct | Ungrounded | Median input tokens | Median generation |
|---|---|---|---|---|---|---|
| `baseline` | 21/35 | 5/10 | 24 | 10 | 2,845 | 1,495 ms |
| `table-rrf8` | **23/35** | 5/10 | 25 | 8 | 3,356 | 1,624 ms |

- **Gained T03, T04, U04; lost T07; net +2 → meets the rule** ([score](../server/results/arms-score-table-rrf-2026-12-12.json), [labels](../server/eval/labels/arms-table-rrf-2026-12-12.labels.json)).
- **T04 passes its condition:** it gives GPT-4 4 (43rd–59th) vs GPT-3.5 1 (0th–7th), the AP Calculus BC row, cited to Table 1. The baseline had the right scores but from a web source that mislabels GPT-3.5, so it was ungrounded.
- **T07 regression:** the answer has the 25% contamination right but gives 67.0% (the full-HumanEval score) as the non-contaminated score (65.58%). The model read the wrong column of Table 11. This is the failure that table chunks are meant to prevent, so column headers are still worth improving.
- **The baseline reproduces** the 2026-10-26 grading of the same capture (21/35, 5/10), which supports grading consistency across rounds.
- **Cost:** +18% median input tokens and +9% median generation time, from 8 chunks instead of 5.
- **Correction (2026-12-19): the evidence column for `table-rrf8` was wrong.** The layer-2 check used by the sheets (`evidenceStatus` in `eval/replay.js`) still ignored only whitespace, while the 11/03 change had taught the other three copies of the matcher to ignore the ` | ` cell separators as well. Table-aware chunks therefore never matched the dataset's quotes, which were taken from the glued PDFLoader text. There is now one shared `squash`, with a regression test. Re-checked on all six frozen captures: the five older ones are unchanged, and in `table-rrf8` 15 question/condition labels change (retrieved: T01, T02, T04, T05, T07 missing → sufficient; M01, M04 missing → partial).
  - Corrected retrieved evidence: `baseline` 20 sufficient / 0 partial / 15 missing (unchanged); `table-rrf8` **26 / 2 / 7** (recorded as 21 / 0 / 14).
  - Grounded-correct when the evidence was sufficient: `baseline` 15/20, `table-rrf8` 20/26.
  - Grounded-correct and the adoption decision don't use this column, so they are unchanged. The committed `arms-score-table-rrf-2026-12-12.json` and its key keep the values recorded at the time.
  - U04 stays `missing` by design: `doc_undisclosed` questions have no evidence quotes.

**What it shows and doesn't:** net +2 is exactly the threshold, on 35 questions graded by one person. It changes chunk text and the retriever (8 chunks instead of 5) at once, so it can't say which one helped. **Adopted as the production default on 2026-12-12:** `PDF_TABLE_AWARE` defaults to on and `RETRIEVAL_METHOD` to `rrf` with top-8; `RETRIEVAL_METHOD=vector` and `PDF_TABLE_AWARE=false` restore the old setup. Production RRF is the same function the capture used, and it reproduced the `table-rrf8` capture's document chunks on 35/35 questions (vector mode reproduced the baseline capture on 35/35). Documents ingested before the switch keep their old chunks until they are re-ingested.

**Limits:** the 11 pt gap and the caption pattern were chosen by looking at this PDF and may not carry over to others. Blinding hides the arm but not the sources: table chunks start with a `[Table N. ...]` header.

## Paraphrase stress test (2026-12-19): RRF's advantage depends on the questions' wording

**Why:** every retrieval choice so far was made and checked on the same 30 document questions, which were written while reading the report. Keyword retrieval (BM25, and so RRF) gains when a question shares words with its evidence. The plan and reading rules were committed before the run ([plan](../server/results/paraphrase-2026-12-19.plan.md), `b98ac7c`).

**Questions:** the 30 document questions reworded ([dataset](../server/eval/datasets/gpt4-report.v1.paraphrased.json), approved by the project owner): same meaning and answer, names a user would type kept (GPT-4, MMLU, HumanEval, AP Calculus BC, ...), other words found in the evidence replaced. Word overlap with the evidence quotes 0.29 → 0.08.

**Runs:** four layer-2 sweeps at `b98ac7c`, clean tree, generic stopwords. The two original-question sweeps reproduce the 2026-11-03 sweeps question by question for all 12 method/k pairs. Of 30, evidence sufficient:

| Retriever | Table-aware, original | Table-aware, **paraphrased** | Old chunks, original | Old chunks, **paraphrased** |
|---|---|---|---|---|
| Vector k = 5 | 19 | 16 | 17 | 11 |
| Vector k = 8 | 21 | **19** | 20 | 16 |
| BM25 k = 8 | 24 | 10 | 21 | 9 |
| **RRF k = 8** (production) | **25** | **16** | 20 | 13 |
| Interleave k = 8 | 24 | 17 | 23 | 13 |

Sweeps: table-aware [original](../server/results/retrieval-sweep-2026-12-20T07-31-59-438Z.json), [paraphrased](../server/results/retrieval-sweep-2026-12-20T07-32-01-447Z.json); old chunks (`backup-4f6d1f1d-pre-table-aware`) [original](../server/results/retrieval-sweep-2026-12-20T07-32-03-562Z.json), [paraphrased](../server/results/retrieval-sweep-2026-12-20T07-32-05-640Z.json).

**Reading rules (set before the run):**
- **Lexical-overlap dependence: yes.** On table-aware chunks at k = 8, RRF drops 9 (25 → 16; loses P01, P02, P04, P07, P10, U02, M02, M03, M04, M05; gains T06) while vector drops 2 (21 → 19; loses P04, P07, M05; gains T06). 9 − 2 = 7, well past the threshold of 3. BM25 alone falls from 24 to 10; its evidence MRR from 0.58 to 0.18, while vector's stays at 0.42.
- **Production check: passes.** Production (table-aware, RRF top-8) retrieves 16 paraphrased questions against 11 for the old production (old chunks, vector top-5), so the 12/12 change is still an improvement under rewording.

**What else it shows:**
- **On paraphrased questions RRF adds nothing over vector at the same k.** Table-aware vector top-8 gets 19; RRF top-8 gets 16, and every question RRF gets, vector gets too (vector alone: P01, M02, M03). With few shared words, BM25's list is mostly noise and pushes vector's hits out of the fused top 8.
- **Table-aware chunks help either way:** vector top-8 16 → 19 and RRF top-8 13 → 16 on paraphrased questions. Mostly the table questions keep their evidence because names like "HumanEval" and "AP Calculus BC" were kept.
- **Most of the 12/12 layer-2 gain was more context, not fusion, once wording is controlled:** on paraphrased questions, old vector top-5 → table-aware vector top-8 is 11 → 19.

**What it doesn't show:** real users' wording is somewhere between the two sets: the originals were written from the passages, the paraphrases were written to avoid them. One set of paraphrases by one writer. Layer 2 only; no answers were generated. No production change follows from the pre-set rules; whether to move to table-aware vector top-8, or a fusion that weights vector more, would need its own plan and an end-to-end run. An agentic retriever that writes its own keyword queries could make BM25 useful again, and this paraphrased set is the natural test for it.

## Earlier results

[scripts/eval.js](../server/scripts/eval.js) runs the dataset live through `/chat` and grades with an LLM judge. Its 2026-10-20 runs ([docs](../server/results/eval-2026-10-20T00-56-34-170Z.json), [web](../server/results/eval-2026-10-20T01-07-20-397Z.json), [hybrid](../server/results/eval-2026-10-20T01-20-53-949Z.json)) used the same Qwen3-8B as judge, which turned out **too lenient to trust**: it passed most "I don't know" answers and some wrong facts. Their judged pass rates (30/35, 23/35, 29/35) are not quality numbers. The retrieval metrics and latencies in those files are still valid.

The first runs used the **earlier demo document** (an HBS teaching note on the Lean Startup, removed because its license didn't allow redistribution) and 10 easy questions. They show the effect of the redesign on prompt size and latency, not answer quality:

| Run | Requests completed | LLM calls per question | Input tokens per question | Median latency (warm) |
|---|---|---|---|---|
| Original design: two pipelines, two answers ([`baseline-dual`](../server/results/eval-2026-10-18T06-07-34-126Z.json)) | 3/10 | 2 | ~29.5k (web) + ~0.6k (doc) | 263–332 s (all 3) |
| `hybrid` mode after the redesign ([results](../server/results/eval-2026-10-18T07-18-49-182Z.json)) | 10/10 | 1 | 1,036–1,235 | 7.8 s |

The original design sent SerpAPI's raw JSON to the model, 50–74k characters per question, which exceeded the 32k context for 7 of 10 questions; the truncation guard caught each one.

These numbers come from one local machine. Don't compare them with measurements from a different model server or GPU.
