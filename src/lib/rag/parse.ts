import fs from "node:fs/promises";
import path from "node:path";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { env, hasGemini, isLocalLLM } from "@/lib/env";
import type { PageSpan } from "./chunk";
import { ocrPdfPages } from "./ocr";

export type ParsedDocument = {
  title: string;
  text: string;
  pageCount?: number;
  /** Character range of each page in `text` (PDF only). */
  pages?: PageSpan[];
};

/** Average characters per page below which a PDF is treated as scanned images. */
const SCANNED_PDF_CHARS_PER_PAGE = 40;

export class ScannedPdfError extends Error {
  constructor() {
    super(
      "PDF gần như không có lớp văn bản (có thể là bản scan/ảnh). " +
        "Hãy bật OCR (ENABLE_OCR, cần GEMINI_API_KEY) hoặc dùng bản PDF có thể chọn chữ.",
    );
    this.name = "ScannedPdfError";
  }
}

function estimatePages(text: string) {
  return Math.max(1, Math.ceil(text.length / 1800));
}

export async function parseDocument(
  filePath: string,
  mimeType: string,
): Promise<ParsedDocument> {
  const ext = path.extname(filePath).toLowerCase();
  const buffer = await fs.readFile(filePath);
  const fallbackTitle = path.basename(filePath, ext);

  if (
    ext === ".md" ||
    ext === ".txt" ||
    mimeType === "text/markdown" ||
    mimeType === "text/plain"
  ) {
    const text = buffer.toString("utf8").replace(/^﻿/, "");
    return { title: fallbackTitle, text, pageCount: estimatePages(text) };
  }

  if (
    ext === ".docx" ||
    mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    // Present at runtime but missing from mammoth's type definitions.
    const md = mammoth as unknown as { convertToMarkdown: typeof mammoth.convertToHtml };
    const result = await md.convertToMarkdown({ buffer });
    // mammoth escapes Markdown punctuation ("công ty\."); keep plain text for search and display.
    const text = result.value.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");
    return {
      title: fallbackTitle,
      text,
      pageCount: estimatePages(text),
    };
  }

  if (ext === ".pdf" || mimeType === "application/pdf") {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      const pageTexts = result.pages.length
        ? [...result.pages].sort((a, b) => a.num - b.num)
        : [{ num: 1, text: result.text }];

      const pageCount = result.total || pageTexts.length;
      let pageContents = pageTexts.map((page) => ({ page: page.num, text: page.text }));

      // Pages with (almost) no text layer are scans/images: OCR just those pages.
      const visible = (text: string) => text.replace(/\s+/g, "").length;
      const lowText = pageContents
        .filter((page) => visible(page.text) < SCANNED_PDF_CHARS_PER_PAGE)
        .map((page) => page.page);
      const looksScanned =
        visible(pageContents.map((p) => p.text).join("")) <
        SCANNED_PDF_CHARS_PER_PAGE * Math.max(1, pageCount);

      const config = env();
      if (lowText.length && config.ENABLE_OCR && hasGemini() && !isLocalLLM()) {
        if (lowText.length > config.OCR_MAX_PAGES) {
          throw new Error(
            `PDF có ${lowText.length} trang cần OCR, vượt giới hạn ${config.OCR_MAX_PAGES} trang (OCR_MAX_PAGES).`,
          );
        }
        const ocr = await ocrPdfPages(buffer, lowText, fallbackTitle);
        pageContents = pageContents.map((page) =>
          ocr.has(page.page) ? { page: page.page, text: ocr.get(page.page)! } : page,
        );
        console.info(`OCR: ${ocr.size}/${lowText.length} page(s) transcribed for "${fallbackTitle}".`);
      } else if (looksScanned) {
        throw new ScannedPdfError();
      }

      // Join pages with a blank line and remember where each one lives.
      const pages: PageSpan[] = [];
      let text = "";
      for (const page of pageContents) {
        if (text) text += "\n\n";
        const start = text.length;
        text += page.text;
        pages.push({ page: page.page, start, end: text.length });
      }

      if (visible(text) < SCANNED_PDF_CHARS_PER_PAGE) {
        throw new ScannedPdfError();
      }
      return { title: fallbackTitle, text, pageCount, pages };
    } finally {
      await parser.destroy();
    }
  }

  throw new Error(`Unsupported file type: ${ext || mimeType}`);
}
