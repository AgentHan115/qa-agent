// Ingestion pipeline: load PDF -> chunk -> embed -> store in Chroma
// This runs ONCE per document on upload, not on every query.
// Each document gets its own Chroma collection (named by documentId),
// so queries hit the right collection directly — no cross-document leakage.

import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { Chroma } from "@langchain/community/vectorstores/chroma";
import { countVectors, deleteVectors } from "./lib/vectors.js";
import { createEmbeddings } from "./lib/llm.js";
import { forgetDocumentStore } from "./pipeline/retrieve.js";
import { TableAwarePDFLoader, tableAwareFromEnv, tableHeaders, withTableHeaders } from "./lib/pdf-tables.js";

const CHROMA_URL = process.env.CHROMA_URL || "http://localhost:8000";
export const CHUNK_SIZE = 500;
export const CHUNK_OVERLAP = 50;

// Flatten metadata to primitives only. Nested objects are JSON-stringified,
// arrays are dropped (Chroma typed arrays aren't needed here).
const sanitizeMetadata = (metadata) =>
  Object.fromEntries(
    Object.entries(metadata)
      .map(([k, v]) => {
        if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
          return [k, v];
        }
        if (typeof v === "object" && !Array.isArray(v)) {
          return [k, JSON.stringify(v)]; // flatten nested objects to a string
        }
        return null; // drop arrays and anything else unexpected
      })
      .filter(Boolean)
  );

// `embeddings` is injectable so tests can ingest without calling the API.
export const ingestDocument = async (
  documentId,
  filePath,
  filename,
  { embeddings = createEmbeddings(), tableAware = tableAwareFromEnv() } = {}
) => {
  // Step 1: Load PDF (table-aware: cells separated, see lib/pdf-tables.js)
  const loader = tableAware ? new TableAwarePDFLoader(filePath) : new PDFLoader(filePath);
  const docs = await loader.load();

  // Step 2: Chunk the text; table-aware chunks also get their table's caption and columns
  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: CHUNK_SIZE,
    chunkOverlap: CHUNK_OVERLAP,
  });
  const split = await splitter.splitDocuments(docs);
  const chunks = tableAware ? withTableHeaders(split, tableHeaders(docs)) : split;

  // Step 3: Sanitize metadata — Chroma only accepts string, number, boolean, or null.
  // PDFLoader injects nested objects (e.g. pdf: { info: {...} }) that Chroma rejects.
  // The page number lives in the nested `loc` object, which gets stringified here
  // (and LangChain's Chroma wrapper drops `loc` entirely), so lift it to a flat field.
  const sanitizedChunks = chunks.map((chunk) => ({
    ...chunk,
    metadata: {
      ...sanitizeMetadata(chunk.metadata),
      page: chunk.metadata.loc?.pageNumber ?? null,
    },
  }));

  // Step 4: Embed and persist into a dedicated Chroma collection for this document.
  // Using documentId as the collection name gives us free, perfect isolation
  // without any metadata filtering at query time.
  // Retries must be idempotent: start from an empty collection and use
  // deterministic ids, so a retry after a partial write can't duplicate vectors.
  await deleteVectors(documentId);
  forgetDocumentStore(documentId); // cached query handles point at the old collection
  const vectorStore = new Chroma(embeddings, {
    collectionName: documentId,
    url: CHROMA_URL,
  });
  await vectorStore.addDocuments(sanitizedChunks, {
    ids: sanitizedChunks.map((_, i) => `${documentId}:${i}`),
  });

  // Only report success once the vectors are actually there.
  const stored = await countVectors(documentId);
  if (stored !== sanitizedChunks.length) {
    throw new Error(`Chroma stored ${stored} of ${sanitizedChunks.length} chunks for ${documentId}`);
  }

  return { chunkCount: sanitizedChunks.length };
};
