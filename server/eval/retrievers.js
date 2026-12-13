// Experimental document retrievers for eval/capture-contexts.js. Each has the
// signature of pipeline/retrieve.js's retrieveDocuments(question, documentId,
// meta) and returns [{ text, page, distance }], so it can be passed to the
// production prepareContext without changing the pipeline.

import { formatQuery } from "../lib/llm.js";
import { indexCacheFor } from "../pipeline/retrieve.js";

// RRF is production's retriever since 2026-12-12; one implementation serves both.
export { createRrfRetriever } from "../pipeline/retrieve.js";

// Vector top-k exactly as the vector retriever ranks it, then the best BM25 chunks
// not already included, until keywordK more are added. The vector results
// always come first and are never dropped, so the context only grows.
export const createVectorPlusKeywordRetriever = ({
  vectorK = 5,
  keywordK = 3,
  chromaUrl = process.env.CHROMA_URL || "http://localhost:8000",
} = {}) => {
  const cache = indexCacheFor(chromaUrl);

  return async (question, documentId, meta) => {
    const { chunks, byText, bm25 } = await cache.index(documentId);
    const store = cache.store(documentId);

    let t = Date.now();
    const queryVector = await store.embeddings.embedQuery(formatQuery(question));
    meta.embed_ms = Date.now() - t;

    t = Date.now();
    const dense = await store.similaritySearchVectorWithScore(queryVector, vectorK);
    meta.chroma_ms = Date.now() - t;

    const docs = dense.map(([doc, distance]) => ({
      text: doc.pageContent,
      page: typeof doc.metadata?.page === "number" ? doc.metadata.page : null,
      distance,
    }));
    const taken = new Set(dense.map(([doc]) => byText.get(doc.pageContent)));
    const hits = docs.map(({ page, distance }) => ({ page, distance, source: "vector" }));

    t = Date.now();
    for (const { index, score } of bm25(question, vectorK + keywordK + 20)) {
      if (docs.length >= vectorK + keywordK) break;
      if (taken.has(index)) continue;
      taken.add(index);
      docs.push({ text: chunks[index].text, page: chunks[index].page, distance: null });
      hits.push({ page: chunks[index].page, bm25: score, source: "bm25" });
    }
    meta.bm25_ms = Date.now() - t;
    meta.chunks = docs.length;
    meta.hits = hits;
    meta.method = `vector${vectorK}+bm25${keywordK}`;
    return docs;
  };
};
