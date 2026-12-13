// Table-aware PDF text: on by default since 2026-12-12; PDF_TABLE_AWARE=false
// restores LangChain's PDFLoader. Changing it requires re-ingesting documents.
//
// LangChain's PDFLoader joins text items on the same line with "", which glues
// table cells together: "AP Calculus BC4 (43rd - 59th)4 (43rd - 59th)1 (0th - 7th)".
// Keyword search can't match "BC", and a chunk cut from the middle of a table
// has lost the caption and column names, so neither retrieval nor the model can
// tell which column is GPT-3.5 or which table a number came from.
//
// Two changes, measured in docs/evaluation.md:
//   A. Items on the same line more than CELL_GAP points apart are table cells
//      and are joined with " | ". In the demo PDF, prose gaps stay under 10 pt
//      and cell gaps are 12 pt or more.
//   B. A chunk containing cells, on a page with a table caption, is prefixed
//      with the page's caption(s) and its first row of cells (the column names).

import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import { Document } from "@langchain/core/documents";

export const CELL_GAP = 11;
export const CELL_SEPARATOR = " | ";
const CAPTION = /^Table \d+[.:]/;
const CAPTION_CHARS = 120;

export const tableAwareFromEnv = () => process.env.PDF_TABLE_AWARE !== "false";

// Same as PDFLoader.parse (one Document per page, same metadata), except for
// the cell separator.
export class TableAwarePDFLoader extends PDFLoader {
  async parse(raw, metadata) {
    const { getDocument, version } = await this.pdfjs();
    const pdf = await getDocument({
      data: new Uint8Array(raw.buffer),
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: true,
    }).promise;
    const meta = await pdf.getMetadata().catch(() => null);
    const documents = [];
    for (let i = 1; i <= pdf.numPages; i += 1) {
      const content = await (await pdf.getPage(i)).getTextContent();
      if (content.items.length === 0) continue;
      let lastY;
      let prev;
      const textItems = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        if (lastY === item.transform[5] || !lastY) {
          const gap = prev ? item.transform[4] - (prev.transform[4] + prev.width) : 0;
          textItems.push(gap > CELL_GAP ? CELL_SEPARATOR + item.str : item.str);
        } else {
          textItems.push(`\n${item.str}`);
        }
        lastY = item.transform[5];
        prev = item;
      }
      documents.push(
        new Document({
          pageContent: textItems.join(this.parsedItemSeparator),
          metadata: {
            ...metadata,
            pdf: { version, info: meta?.info, metadata: meta?.metadata, totalPages: pdf.numPages },
            loc: { pageNumber: i },
          },
        })
      );
    }
    if (this.splitPages) return documents;
    if (documents.length === 0) return [];
    return [new Document({ pageContent: documents.map((d) => d.pageContent).join("\n\n"), metadata })];
  }
}

// "Table 2.Performance of GPT-4 on academic benchmarks.  We compare..." ->
// "Table 2. Performance of GPT-4 on academic benchmarks."
const shortCaption = (line) => {
  const [, label, rest] = line.match(/^(Table \d+[.:])\s*(.*)$/);
  const sentence = rest.split(CELL_SEPARATOR).join(" ").match(/^.*?\.(?=\s|$)/)?.[0] ?? rest;
  return `${label} ${sentence}`.slice(0, CAPTION_CHARS).trim();
};

// One header per page that has a table caption: "[Table 1. ... Columns: Exam | GPT-4 | ...]".
export const tableHeaders = (pages) =>
  new Map(
    pages.flatMap((page) => {
      const lines = page.pageContent.split("\n");
      const captions = lines.filter((l) => CAPTION.test(l)).map(shortCaption);
      if (!captions.length) return [];
      const columns = lines.find((l) => l.includes(CELL_SEPARATOR) && !CAPTION.test(l));
      const header = `[${captions.join(" ")}${columns ? ` Columns: ${columns}` : ""}]`;
      return [[page.metadata.loc.pageNumber, header]];
    })
  );

export const withTableHeaders = (chunks, headers) =>
  chunks.map((chunk) => {
    const header = headers.get(chunk.metadata.loc?.pageNumber);
    if (!header || !chunk.pageContent.includes(CELL_SEPARATOR)) return chunk;
    return new Document({ pageContent: `${header}\n${chunk.pageContent}`, metadata: chunk.metadata });
  });
