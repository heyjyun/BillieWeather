# Agent D2 (independent QA): cancellation, concurrency, failure modes, PDF edges, website reader

Label `claude-e5a1502e-d2`, 2026-12-06. Tests: `clients/universal/test/ocr-qa/{cancelEngine,concurrentOrchestrator,engineFailureModes,pdfEdgeCases,railsCancelReuse}.test.ts`, harness `ppocrHarness.ts`.

Rows for `docs/qa/ocr/DEFECTS.md` (the file was claimed by the lead, so not edited here):

| Id | Sev | Title | Evidence | Status |
| --- | --- | --- | --- | --- |
| D-29 | Low-Medium | A PP-OCR Worker loaded by `initialize()` and then not used (document cancelled while the models loaded, orchestrator init shared) never got the idle release: the Worker with several hundred MB stayed resident until the next document | `onnxEngine.ts` `start()` armed no idle timer; `cancelEngine.test.ts` "an abort during model load does not leave a loaded Worker resident" failed before, passes after | **Fixed**: `start()` arms the idle release when no document is running |
| D-30 | Low | A text/scanned PDF with 21-50 pages read through `readLocalDocument` with a page limit above 20 was reported `pdf_unreadable` (finance-core `PDF_MAX_PAGES` = 20 inside `readPdfPages`), not `unsupported` | `pdfEdgeCases.test.ts` "statement: exactly 20 pages ... one more is refused with unsupported" failed before. No current caller passes a limit above 20 | **Fixed**: `readLocalDocument.ts` maps `pdf_page_limit` to `unsupported` |
| D-31 | Medium (cancel unresponsive) | `withTesseractFallback`: when PP-OCR had failed and the lazy Tesseract load was still running, Cancel did not take effect until the load finished (never, on a stuck load) | `railsCancelReuse.test.ts` "Tesseract is still loading when the person cancels" HANG before, passes after | **Fixed**: `railsOcrEngine.ts` stops waiting on abort; the load continues and is reused |

Not found (held): cancellation at every phase of the engine and orchestrator (typed cancelled, no extra pages, Worker ended, no timers, no unhandled rejections), two documents at once, sync-throw / rejected / hung engines, truncated / zero-page / encrypted PDFs, website reader reuse after a real abort.
