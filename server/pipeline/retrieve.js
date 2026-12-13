// Document retrieval: find the chunks of a document that best match the
// question, keeping their page numbers for citations.
//
// RETRIEVAL_METHOD selects how:
//   rrf (default)  reciprocal rank fusion of vector and BM25 rankings (top 50
//                  of each, c = 60), then the top RETRIEVAL_TOP_K (default 8).
//                  Adopted 2026-12-12 with table-aware ingestion: 23 vs 21 of
//                  35 grounded-correct against vector top-5 (docs/evaluation.md).
//   vector         the previous default: embedding similarity, top
//                  RETRIEVAL_TOP_K (default 5).

import { Chroma } from "@langchain/community/vectorstores/chroma";
import { createEmbeddings, formatQuery } from "../lib/llm.js";
import { VectorsMissingError } from "../lib/vectors.js";
import { createBm25, reciprocalRankFusion } from "../lib/bm25.js";

const CHROMA_URL = process.env.CHROMA_URL || "http://localhost:8000";
export const RETRIEVAL_METHODS = ["rrf", "vector"];
export const RETRIEVAL_METHOD = process.env.RETRIEVAL_METHOD || "rrf";
if (!RETRIEVAL_METHODS.includes(RETRIEVAL_METHOD)) {
  throw new Error(`RETRIEVAL_METHOD must be one of ${RETRIEVAL_METHODS.join(", ")} (got "${RETRIEVAL_METHOD}")`);
}
export const TOP_K = parseInt(process.env.RETRIEVAL_TOP_K || (RETRIEVAL_METHOD === "rrf" ? "8" : "5"), 10);
export const RRF_DEPTH = 50;

// Per-document vector store, all chunks (for BM25 and stable identities) and a
// BM25 index, loaded once per document and per Chroma URL. The vector store
// resolves its collection on first use and keeps it, so later queries skip the
// collection lookup.
const caches = new Set();
const createIndexCache = (chromaUrl) => {
  const stores = new Map(); // documentId -> Chroma
  const indexes = new Map(); // documentId -> Promise<{ chunks, byText, bm25 }>
  const cache = {
    store(documentId) {
      if (!stores.has(documentId)) {
        stores.set(documentId, new Chroma(createEmbeddings(), { collectionName: documentId, url: chromaUrl }));
      }
      return stores.get(documentId);
    },
    index(documentId) {
      if (!indexes.has(documentId)) {
        const loading = (async () => {
          const collection = await cache.store(documentId).ensureCollection();
          const all = await collection.get({ include: ["documents", "metadatas"] });
          // A ready document always has chunks; none means its vectors are gone.
          if (all.ids.length === 0) throw new VectorsMissingError(documentId);
          const chunks = all.ids.map((id, i) => ({ id, text: all.documents[i], page: all.metadatas[i]?.page ?? null }));
          const byText = new Map();
          chunks.forEach((c, i) => byText.has(c.text) || byText.set(c.text, i));
          return { chunks, byText, bm25: createBm25(chunks.map((c) => c.text)) };
        })();
        loading.catch(() => cache.forget(documentId));
        indexes.set(documentId, loading);
      }
      return indexes.get(documentId);
    },
    forget(documentId) {
      stores.delete(documentId);
      indexes.delete(documentId);
    },
  };
  caches.add(cache);
  return cache;
};
const productionCache = createIndexCache(CHROMA_URL);

// Re-ingestion replaces the collection, so cached handles and chunk indexes
// would point at the old one.
export const forgetDocumentStore = (documentId) => caches.forEach((c) => c.forget(documentId));

const toDoc = ([doc, distance]) => ({
  text: doc.pageContent,
  page: typeof doc.metadata?.page === "number" ? doc.metadata.page : null,
  distance,
});

// Vector similarity top-k. Returns [{ text, page, distance }], best match
// first. Timings go into `meta`.
const vectorSearch = async (cache, question, documentId, meta, k) => {
  const store = cache.store(documentId);

  let t = Date.now();
  // Instruction-tuned embedders get a query prefix; stored chunks have none.
  const queryVector = await store.embeddings.embedQuery(formatQuery(question));
  meta.embed_ms = Date.now() - t;

  t = Date.now();
  let results;
  try {
    results = await store.similaritySearchVectorWithScore(queryVector, k);
  } catch (err) {
    cache.forget(documentId);
    throw err;
  }
  meta.chroma_ms = Date.now() - t;

  // A ready document always has at least one chunk, so zero hits means the
  // vectors are gone (the wrapper's getOrCreateCollection hides a missing
  // collection by creating an empty one). Fail loudly instead of answering
  // from empty context.
  if (results.length === 0) {
    cache.forget(documentId);
    throw new VectorsMissingError(documentId);
  }
  return results;
};

export const retrieveVector = async (question, documentId, meta, k = TOP_K) => {
  const docs = (await vectorSearch(productionCache, question, documentId, meta, k)).map(toDoc);
  meta.chunks = docs.length;
  // Ranked pages before deduplication, so retrieval metrics see the raw top-k.
  meta.hits = docs.map(({ page, distance }) => ({ page, distance }));
  meta.method = `vector${k}`;
  return docs;
};

// Reciprocal rank fusion of the vector and BM25 top-`depth`, then the top k.
// Fused order decides the context order. Production uses it, and
// eval/capture-contexts.js's --retriever=rrf uses this same function.
export const createRrfRetriever = ({ k = 8, depth = RRF_DEPTH, chromaUrl = CHROMA_URL } = {}) => {
  const cache = chromaUrl === CHROMA_URL ? productionCache : createIndexCache(chromaUrl);

  return async (question, documentId, meta) => {
    const { chunks, byText, bm25 } = await cache.index(documentId);
    const dense = await vectorSearch(cache, question, documentId, meta, depth);
    const denseIndices = dense.map(([doc]) => {
      const i = byText.get(doc.pageContent);
      if (i === undefined) {
        // The collection changed after the chunks were loaded.
        cache.forget(documentId);
        throw new Error("A vector hit doesn't match any stored chunk text");
      }
      return i;
    });
    const distance = new Map(dense.map(([doc, d]) => [byText.get(doc.pageContent), d]));

    const t = Date.now();
    const keyword = bm25(question, depth).map((h) => h.index);
    meta.bm25_ms = Date.now() - t;

    const fused = reciprocalRankFusion([denseIndices, keyword]).slice(0, k);
    const docs = fused.map((i) => ({ text: chunks[i].text, page: chunks[i].page, distance: distance.get(i) ?? null }));
    meta.chunks = docs.length;
    meta.hits = fused.map((i) => ({
      page: chunks[i].page,
      vector_rank: denseIndices.includes(i) ? denseIndices.indexOf(i) + 1 : null,
      bm25_rank: keyword.includes(i) ? keyword.indexOf(i) + 1 : null,
    }));
    meta.method = `rrf${k}(vector${depth},bm25${depth})`;
    return docs;
  };
};

// Exposed for eval/retrievers.js (vector top-k plus BM25).
export const indexCacheFor = (chromaUrl = CHROMA_URL) => (chromaUrl === CHROMA_URL ? productionCache : createIndexCache(chromaUrl));

const productionRrf = createRrfRetriever({ k: TOP_K });

// The production retriever: [{ text, page, distance }], best match first.
export const retrieveDocuments = (question, documentId, meta) =>
  RETRIEVAL_METHOD === "rrf" ? productionRrf(question, documentId, meta) : retrieveVector(question, documentId, meta);
