# Phase 4: Multi-Format Document Upload Support (PDF, Word `.docx`, Plain Text `.txt`, Markdown `.md`)

This specification extends the existing PDF-only upload pipeline so users can upload **PDF (`.pdf`)**, **Word (`.docx`)**, **Plain Text (`.txt`)**, and **Markdown (`.md`)** files seamlessly, normalizing every format into the exact same `RawPageText[]` (`{ pageNumber, text }[]`) contract consumed by Pass 0, Pass 1, Pass 2, and SSE streaming.

## 1. Supported Formats & Validation Rules

| Format | Extensions & MIME Types | Signature / Validation Check | Extraction Strategy |
| :--- | :--- | :--- | :--- |
| **PDF** | `.pdf` (`application/pdf`) | First 5 bytes equal `%PDF-`, max 10 MB, max 50 pages | Existing `extractTextFromPdfBuffer` (`pdfjs-dist` + CMap + Arabic recovery + Gemini multimodal OCR fallback) |
| **Word** | `.docx` (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`) | ZIP magic bytes (`50 4B 03 04`) containing `word/document.xml`, max 10 MB | Extract clean paragraphs & headings via `mammoth` (`mammoth.extractRawText({ buffer })`), apply `normalizeTextNFC`, and segment into virtual pages via `segmentDocumentPages(text, undefined, { targetCharsPerPage: 1800, maxPages: 50 })` |
| **Plain Text / Markdown** | `.txt`, `.md` (`text/plain`, `text/markdown`) | Valid UTF-8 text (reject binary null bytes `\x00`), max 10 MB | Decode UTF-8 (strip UTF-8 BOM if present), apply `normalizeTextNFC`, and segment into virtual pages via `segmentDocumentPages(text, undefined, { targetCharsPerPage: 1800, maxPages: 50 })` |
| **Legacy `.doc` (Rejected Cleanly)** | `.doc` (`application/msword`) | OLE2 signature (`D0 CF 11 E0`) | Return structured `SourceExtractionError('UNSUPPORTED_LEGACY_DOC')` with clear guidance to re-save as `.docx` or `.pdf` |

## 2. Unified Extraction Return Contract (`server/modules/sources.ts`)

Introduce a unified dispatcher `extractTextFromUploadedFile(buffer, originalFilename, mimeType, options?)` that returns the **exact same shape** as `extractTextFromPdfBuffer`:

```ts
export interface ExtractedDocumentResult {
  title: string;
  text: string;
  pages: string[];
  pageDiagnostics: PageExtractionDiagnostic[];
  pageCount: number;
  language: 'en' | 'ar' | 'mixed';
  contentHash: string;
  sourceFormat: 'pdf' | 'docx' | 'txt' | 'md';
  recoveryMethod?: 'pdfjs' | 'pdfjs_recovered' | 'multimodal_ocr' | 'docx_parser' | 'utf8_text';
}
```

* Enforce `MIN_EXTRACTED_CHARS = 150` (`SOURCE_TEXT_TOO_SHORT`) consistently across all 4 formats.
* Compute SHA-256 `contentHash` and `detectTextLanguage(normalized)` identically across all formats so SQLite caching (`document_profiles`), Pass 0, Pass 1, Pass 2, and SSE streaming require **zero downstream changes**.

## 3. Prompt 4 — Phase 4 Implementation (Copy-Paste to Coding Agent)

```text
PHASE 4 REFACTOR: Add support for uploading Word (`.docx`), Plain Text (`.txt`), and Markdown (`.md`) files alongside PDF (`.pdf`) across backend ingestion and the frontend uploader.

Requirements:
1. Install `mammoth` (for clean `.docx` extraction in Node ESM) or use an already-installed OOXML/ZIP text extractor if present in `package.json`. Keep all server imports strictly Node native TypeScript compatible (explicit `.ts` relative extensions, `import type`, no `enum`).
2. In `server/modules/sources.ts`:
   - Create a unified `extractTextFromUploadedFile(buffer: Buffer, originalFilename: string, mimeType?: string, options?: ExtractPdfOptions)` dispatcher supporting `.pdf`, `.docx`, `.txt`, and `.md` (10 MB limit, Multer RAM `memoryStorage`).
   - Route `.pdf` to the existing `extractTextFromPdfBuffer` unchanged.
   - Validate `.docx` by ZIP magic bytes (`0x50 0x4B 0x03 0x04`), extract raw text preserving paragraph breaks, normalize via `normalizeTextNFC`, and split into virtual pages via `segmentDocumentPages(normalized, undefined, { targetCharsPerPage: 1800, maxPages: 50 })`.
   - Validate `.txt` and `.md` as valid UTF-8 without null bytes, strip BOM if present, normalize via `normalizeTextNFC`, and split via `segmentDocumentPages(normalized, undefined, { targetCharsPerPage: 1800, maxPages: 50 })`.
   - Reject legacy binary `.doc` with a clear `SourceExtractionError` (`UNSUPPORTED_FILE_FORMAT`) instructing the user to convert to `.docx` or `.pdf`.
   - Enforce `MIN_EXTRACTED_CHARS = 150`, compute `contentHash` (SHA-256) and `detectTextLanguage`, and return the exact same `{ title, text, pages, pageDiagnostics, pageCount, language, contentHash }` contract so `server/modules/sessions.ts` and `progressive-stream` work identically for all 4 formats.
   - Update Multer's file filter and upload route validation in `server/modules/sources.ts` to accept `.pdf`, `.docx`, `.txt`, and `.md`.
3. In the frontend upload component (`src/components/SourceComposer.tsx` or active uploader):
   - Update the file input `accept` attribute to `.pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown` and update dropzone helper copy to list PDF, Word (.docx), TXT, and Markdown (.md).
   - Run client-side `extractPdfPagesInBrowser` ONLY when the selected file is a `.pdf`; for `.docx`, `.txt`, and `.md`, upload directly to the server endpoint without invoking `pdfjs-dist` in the browser.
4. Add unit tests covering `.docx`, `.txt`, `.md` extraction (including Arabic UTF-8 text and virtual page segmentation up to 50 pages) and legacy `.doc` rejection.
5. Run `npm run build` and `npx tsx --test` on the extraction and curriculum test suites and verify all pass.
```
