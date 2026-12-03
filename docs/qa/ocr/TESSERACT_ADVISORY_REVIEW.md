# Tesseract security advisory review (Agent 6, Stage D, 2026-12-03)

Owner requirement: the advisories are **not** treated as solved by resource limits (pixel, byte, page or
time limits). Limits are listed only where they are *input validation* that makes a trigger impossible, and
never as the remediation of a memory-safety defect. Reviewed against `main` at `f0ffe1f9`. No document was
uploaded anywhere; every input used here is synthetic.

## 1. What ships

| Component | Shipped revision | How established |
| --- | --- | --- |
| tesseract.js / tesseract.js-core | 7.0.0 / 7.0.0 (newest on npm) | `package-lock.json`, `node_modules/*/package.json` |
| Tesseract | Balearica fork `2a9c1c49`; VERSION file says 5.3.0, the binary reports **`5.1.0-288-g2a9c1`** (2022) | `new TessBaseAPI().Version()` on all three shipped cores (Stage A run); `THIRD_PARTY_NOTICES.txt` (5833b604) |
| Leptonica | `4af068b5` (2022-03-10), 1.83 development | notices; `gh api` on the pinned submodule |
| libpng | `a37d4836`, `1.6.38.git` | `png.h` at the pinned commit |
| zlib | `21767c65`, 1.2.12 | `zlib.h` at the pinned commit |
| libjpeg (IJG) | LuaDist `6c0fcb8d`, **9a (19-Jan-2014)** | `jversion.h` at the pinned commit |
| libwebp | `20ef03ee` (2022-04-07) | commit date |
| libtiff, giflib | `b51bb157`, `fa376720` | notices |
| OpenLibm | `ae2d9169` | notices (math only; no input parsing) |
| JPEG 2000 (OpenJPEG) | **not compiled in**: `build-leptonica.sh` at v7.0.0 passes `-DHAVE_LIBJP2K=0` | `gh api` on the build script |

Shipped variants are the `*-lstm` cores; the legacy classifier is compiled out (its parameters are absent
from `tesseract-core-lstm.wasm`), and the app requests `OEM.LSTM_ONLY`.

## 2. Our input path (what reaches which parser)

- **Images (attacker-controlled):** any statement, receipt or screenshot a person imports, possibly sent by a
  third party. Before Tesseract is given a page:
  1. `readLocalDocument` and the engine apply the shared policy (`finance-core ocr/policy.ts`: 25 MB, 50 MP,
     side ≤ 16 384 px) from the header;
  2. `tesseractEngine.ts` → `recognizePage` calls `imageSize()` (`src/services/ocr/imageSize.ts`), which reads
     dimensions **only** from a PNG signature or a JPEG SOI + SOF marker; anything else throws `undecodable`
     and the page becomes a `recognition_failed` error **without being sent to the worker**;
  3. HEIC is refused explicitly; PDFs are rendered by pdf.js to PNG (`pdfRaster.ts`), so Tesseract never sees a PDF.
  Consequence: in our flow Leptonica only ever runs its **PNG reader (libpng + zlib)** and its **JPEG reader
  (IJG libjpeg 9a)** on attacker bytes. Its sniffing (`findFileFormatBuffer`) keys on the same magic bytes,
  so a file our gate accepts as PNG/JPEG is decoded by that reader and no other.
  **Verified by run** (`documentLimits.accept.ts`, f0ffe1f9 export): a *valid* WebP, TIFF and BMP each come
  back as `recognition_failed` with no page (a decoded all-white image would come back as a page with no
  lines). Leptonica's PNG reader at the pinned commit calls `png_read_png` (and `png_read_info` only in two
  header helpers), never `png_read_end`, the simplified `png_image_*` API or `png_set_quantize`
  (`src/pngio.c` read with `gh api`).
- **Models (`.traineddata`):** only the three bundled files (`eng`, `chi_sim`, `chi_tra`, 4.0.0_best_int).
  Apps: packaged with the binary, hash-identical to the pinned npm packages. Browsers: the service worker
  (`public/ocr-sw.js`, D-04/D-13) caches and serves an `/ocr/` file only if its SHA-256 matches the build's
  manifest. No UI, API or file path lets a person or a document supply a model or a UZN zone file.
  Gap (Info): with `cacheMethod: "write"` (Rails browser OCR, `src/railsOcr.ts`) tesseract.js also keeps the
  model in IndexedDB and reads that copy first, without re-hashing it. Writing there needs script execution in
  our origin, which already owns the page, so this is persistence after an XSS, not a new entry point.
- **Configuration:** no Tesseract parameters are passed; no `rotateAuto`, so page segmentation is the API
  default (single block, PSM 6): column/tab-stop/table analysis does not run; line finding and fixed-pitch
  detection do. Thresholding method 0 (default). Output `{ blocks: true }` only: no hOCR/PAGE XML/PDF renderer.
- **Sandbox:** WebAssembly in a dedicated Worker (`workerBlobURL: false`) inside the WebView (apps) or the
  browser. Its "file system" is Emscripten's in-memory FS holding the image and the models; it has no host
  file system, no sockets, no ledger, keychain or session token. Network from that Worker is limited by the
  CSP (`connect-src 'self' …` in the apps) and was observed to be zero in Chromium and WebKit
  (`browserNetwork.accept.ts`, f0ffe1f9: 0 requests outside the origin, incl. the missing/corrupt-model cases).
  Memory corruption stays inside the module's linear memory; leaving the sandbox needs a second, independent
  bug in the WebView's WebAssembly engine.

## 3. Advisories, one by one

Sources: `gh api repos/tesseract-ocr/tesseract/security-advisories` (29 advisories, read 2026-12-03, ranges
checked), `gh api repos/pnggroup/libpng/security-advisories`, libpng.org, oss-security 2026-11-05 (zlib 1.4),
NVD/Debian/VulnCheck entries for Leptonica and IJG libjpeg. "Fixed in our build?" is **No** for every
advisory below that is in range: no newer tesseract.js-core exists and nothing is backported.

### 3a. Tesseract, image-triggered (attacker-controlled input)

| Advisory | Sev | Affected range | In our version range? | Reached in our configuration? | Class |
| --- | --- | --- | --- | --- | --- |
| GHSA-jrf4-mx9r-v94h — use-after-free in `PAGE_RES_IT::ReplaceCurrentWord` with several languages | medium | ≥ 4.0.0, ≤ 5.5.3 → 5.5.4 | yes | **Yes**: `eng+chi_sim` / `eng+chi_tra` are loaded together for every document whose language list includes Chinese (the default list does) | **(iii) open** |
| GHSA-fhxm-qh9p-wc39 — heap OOB write + endless loop in fixed-pitch detection, text at the edge of a very wide image | high | ≤ 5.5.4 → 5.5.5 | yes | **Yes (plausible)**: pitch detection runs in single-block mode; the advisory gives no minimum width, and we accept sides up to 16 384 px | **(iii) open** |
| GHSA-xwwv-9h8h-xx8h — crafted images: endless loops, aborts, crashes | medium | ≤ 5.5.4 → 5.5.5 | yes | **Yes** (availability) | **(iii) open** — the 90 s page limit + `worker.terminate()` bound the hang, but per the owner rule that is not a fix |
| GHSA-75cw-g97f-pg6w — OOB in the line finder, thresholding methods 1 and 2, too-large images | medium | ≥ 5.0.0, ≤ 5.5.4 | yes | No: method 0 is always used; no parameter can be set by input | (ii) mitigated by architecture |
| GHSA-7wf8-58wx-cg2r — integer overflow in `TabVector::FitVector` (layout analysis) | high | ≤ 5.5.4 | yes | No: tab-stop analysis does not run in PSM 6 | (ii) |
| GHSA-2h39-p3c8-3vp6 — heap overflow in table detection, skewed page with a side near 32 767 px | high | ≤ 5.5.4 | yes | No: table detection does not run; and no side > 16 384 px passes the header check (input validation of the *trigger*, not a resource limit on the defect) | (ii) |
| GHSA-9jw8-h38w-2m69 — `block_edges` with a UZN zone file | high | ≤ 5.5.4 | yes | No: no UZN file can exist in the Worker's FS | (ii) |
| GHSA-f478-8362-67wj — legacy engine, words > 32 767 bytes | high | ≤ 5.5.4 | yes | No: legacy engine compiled out of the shipped `*-lstm` cores | (ii) |
| GHSA-5vh6-g6xj-pchc — legacy `check_abbreviation` | high | ≥ 5.5.3, ≤ 5.5.4 | **no** (introduced in 5.5.3) | — | not applicable |
| GHSA-vf7v-2h4f-6f4j — PAGE XML renderer, RTL pages | medium | ≥ 5.4.0, ≤ 5.5.3 | **no** (renderer newer than our base) | and no renderer runs | not applicable |

### 3b. Tesseract, model-triggered (`.traineddata`), 19 advisories

GHSA-fxpc-5x59-r9px, -6xhq-wvww-6xfg, -h9g4-frjx-6cj3, -9vwv-49m8-jv9m, -357f-833m-3f83, -5rc4-r384-5c7p,
-pqc9-gv83-r5mf, -96jm-jc65-f968, -m232-6r7p-cwq7, -5j2p-r5vc-q7f3, -f6h7-cqr4-6fx4, -q44c-23p6-5mw6,
-jgq8-pprg-vc68, -7v9h-3q3m-w68g, -2hm8-q5c7-c373, -88qp-4g94-3rf3, -rphx-x795-5qjv (fixed 5.5.4/5.5.5) and
-7j76-5rq5-5jg8, -x3vq-7rr7-5x3h (fixed 5.5.3). All in range. The legacy-template ones (96jm, rphx, 5j2p, 357f)
are compiled out; the LSTM/unicharset/DAWG loader code of the rest **is** in the shipped core and runs at
every start. **Not fixed.** Reachability: only with a substituted model. Models come only from our pinned,
hashed assets (§2); a person or document cannot supply one. → **(ii) mitigated by architecture**, with the
IndexedDB note in §2 as the residual (requires prior same-origin code execution).

### 3c. Libraries inside the same core

| Library / advisory | Affected | In range? | Reached? | Class |
| --- | --- | --- | --- | --- |
| IJG libjpeg 9a — **CVE-2020-14153**, OOB array read in `jdhuff.c` (8 … 9c; fixed 9d) | Huffman decoding of every JPEG | yes | **Yes**: every imported JPEG is decoded by this code | **(iii) open** (read inside WASM memory; can disclose/garble the same page's decoder state into the output, or trap) |
| IJG libjpeg 9a — CVE-2018-11212, divide-by-zero in `alloc_sarray` ("9a and 9d", crafted file) | memory manager | yes | possibly (reports trace it through the cjpeg front end; not proven for the decoder) | (iii) open, availability only: an integer divide by zero **traps** in WebAssembly, so the worst case is a failed page |
| IJG libjpeg 9a — CVE-2020-14152 (`djpeg` ignores `max_memory_to_use`), CVE-2018-11213/-11214 (`rdppm.c`) | command-line tools / PPM reader | yes | No: tool code and the PPM reader are not on Leptonica's JPEG read path | (ii) |
| libpng 1.6.38 — CVE-2026-46675, use-after-free in `png_read_end` after an incomplete zTXt/iTXt/iCCP inflate | ≥ 1.6.0 … 1.6.58 | yes | No: affects only applications that call `png_read_end` before reading rows; the advisory states `png_read_png` users are not affected, and Leptonica's reader uses `png_read_png` | (ii) |
| libpng — CVE-2026-33416 (aliasing in `png_set_tRNS`/`png_set_PLTE`), CVE-2026-34757 (setter UAF) | ≤ 1.6.55 / ≤ 1.6.56 | yes | No: needs the application to free or re-set tRNS/PLTE between `png_read_info` and the transforms; Leptonica calls the setters only in its **writer**, which never runs | (ii) |
| libpng — CVE-2025-64720, -65018, -66293, CVE-2026-22695 (simplified read API) | `png_image_*` | yes | No: simplified API not used | (ii) |
| libpng — CVE-2025-64505, CVE-2026-25646 (`png_set_quantize`/`png_do_quantize`) | quantize transform | yes | No: never requested | (ii) |
| libpng — CVE-2025-64506, CVE-2026-22801 (simplified write) | write path | yes | No | (ii) |
| libpng — CVE-2026-33636 (ARM Neon palette expansion) | Neon code | n/a | No: WebAssembly build has no Neon code | not applicable |
| libpng — CVE-2026-40930 (APNG push parser, 1.8 trunk) | 1.8 only | no | — | not applicable |
| zlib 1.2.12 — CVE-2022-37434 (`inflateGetHeader`) | gzip header | yes | No: libpng never calls `inflateGetHeader`; models are un-gzipped in JavaScript, not by this zlib | (ii) |
| zlib ≤ 1.3.2 — the 2026 set fixed in 1.4 (`inflateGetDictionary`, `inflateSync`, `inflatePrime`, `inflateBack`, `gz*`, deflate, minizip; CVE-2026-85091, CVE-2026-4738) | various | partly | No: libpng's inflate use is `inflateInit2`/`inflate`/`inflateReset`; none of the affected entry points is called | (ii) |
| Leptonica — CVE-2026-137063, heap overflow in `l_byteaInitFromStream` (1.79–1.87, input > 1 GB) | stream reader | yes | No: precondition is a > 1 GB stream; no path accepts more than 25 MB, and images reach Leptonica from memory | (ii) |
| Leptonica — CVE-2026-112213, OOB read in `pixReadMemJp2kCore` | JPEG 2000 | yes | No: JPEG 2000 not compiled in (`HAVE_LIBJP2K=0`) and the gate refuses it | (ii) |
| Leptonica — `sarrayReadStream` negative size (fix `a0ca522b`) | serialized string arrays | yes | No: not on the image read path | (ii) |
| Leptonica — CVE-2020-36277…36281, CVE-2022-38266 | — | **fixed** before `4af068b5` | — | **(i) fixed** |
| libpng — CVE-2019-7317 (`png_image_free`) | ≤ 1.6.36 | **fixed** in 1.6.38 | — | **(i) fixed** |
| libwebp `20ef03ee` — CVE-2023-4863 (lossless decoder heap overflow, exploited in the wild), CVE-2023-1999 | — | yes | No **only because of the PNG/JPEG gate** (§2, test-enforced) | (ii) — fragile: relaxing `imageSize()` to "add WebP support" would expose CVE-2023-4863 |
| libtiff `b51bb157`, giflib `fa376720` — many decoder CVEs after 2022 (not enumerated) | — | yes | No: same gate; TIFF verified refused by test; GIF has no header path in `imageSize()` | (ii) — same fragility |

## 4. Verdict, separated as the owner asked

**(i) Fixed in what we ship:** only the older Leptonica and libpng issues listed above (fixed before the 2022
pins). **None of the 29 Tesseract advisories is fixed**, and no library CVE found after the pins is fixed.

**(ii) Mitigated by architecture (not by limits):** 26 Tesseract advisories (19 model-file, 5 code paths not
compiled in or not run, 2 outside our version range), every libpng and zlib advisory (API/entry points not
used, or Neon-only), the Leptonica stream/JP2K/sarray issues, and all libwebp/libtiff/giflib decoder CVEs.
Two of these rest on single, easily-lost properties that are now tested: the PNG/JPEG-only gate before the
Worker (`documentLimits.accept.ts`), and models coming only from hashed bundled assets.

**(iii) Open — reachable by an attacker-supplied image, unpatched:**
1. GHSA-jrf4-mx9r-v94h — use-after-free, every multi-language read (default when Chinese is in the list);
2. GHSA-fhxm-qh9p-wc39 — heap out-of-bounds write, wide images (plausible);
3. GHSA-xwwv-9h8h-xx8h — hangs/aborts/crashes;
4. CVE-2020-14153 — out-of-bounds read in the 2014 JPEG decoder, every JPEG;
5. CVE-2018-11212 — divide by zero in the JPEG decoder (possible; DoS only).

**Residual risk: Medium.** Integrity of recognized values and availability of the fallback engine; no
confidentiality or host-compromise path identified. A successful exploit inside the Worker can crash or hang
it, or return attacker-chosen text for that page (amounts, dates, payees). That text goes through the same
review step as any OCR output: nothing reaches the ledger before the person confirms (`noLedgerWrite`
4/4), and statement-balance and receipt-arithmetic validators still apply; a forged high-confidence value
would not be flagged by confidence alone. Not Low, because memory-safety defects in parsers of attacker input
are reachable and unfixed. Not High, because the code runs only as WebAssembly in a Worker with no host
access, and escaping needs a second WebView bug.

Where the exposure is highest: since b6716686 (C2, re-tested at 317726ba) Tesseract is the last-resort
engine (statements: ONNX, Vision, Tesseract; receipts/screenshots: Vision, ONNX, Tesseract; never for ja/ko), so
on the Mac only pages the other engines could not read reach it. The ONNX engine decodes images with the
platform decoder (`createImageBitmap`), so it carries none of the bundled-decoder exposure above, but it is
registered only in builds that turn it on. On Windows, Linux and the
WebApp it is today the **only** engine for every document until the ONNX engine ships there.

## 5. Recommended remediation (in order)

1. **Rebuild tesseract.js-core from Tesseract ≥ 5.5.5** with current Leptonica (≥ 1.87 + `a0ca522b`), libpng
   ≥ 1.6.59, zlib ≥ 1.4 and libjpeg-turbo (or IJG ≥ 9f), and **without** libwebp, libtiff and giflib (nothing
   uses them; dropping them removes the fragile gate dependency). Pin by hash, reproduce the build in CI,
   re-run `tesseract.real`, `browser.real` and this harness. This is the only remediation that closes (iii).
2. **Restrict input to pre-decoded pixels**: decode PNG/JPEG with the platform decoder (`createImageBitmap` /
   `OffscreenCanvas` in the WebView, which is patched with the OS/browser) and pass raw RGBA to Tesseract
   (`SetImage` with a pixel buffer instead of an encoded file). This removes items 4–5 and every libpng/zlib/
   libjpeg/libwebp exposure from the WASM core at once, independent of (1). It does not fix items 1–3.
3. **Keep Tesseract last-resort only** (already the Stage B decision on the Mac) and make the ONNX engine the
   primary engine on Windows/Linux/WebApp as soon as it qualifies; consider loading one language model per
   read (no `eng+chi_*` combination) until (1) lands, which takes GHSA-jrf4 out of the default path at an
   accuracy cost that Agent 3 would have to measure.
4. Keep the two architectural properties under test: the PNG/JPEG gate (`documentLimits.accept.ts`) and the
   hashed-model delivery (`ocrAssetIntegrity.test.ts`, service-worker check); add a test that a model read
   from IndexedDB is re-verified, or switch the Rails path to `cacheMethod: "none"` behind the verifying
   service worker.

Not counted as remediation (owner rule): the 25 MB / 50 MP / 16 384 px / page limits, the 60 s load and 90 s
page deadlines, `worker.terminate()`, and the circuit breaker. They bound cost; they do not remove a defect.

## 6. Limits of this review

Advisory text was matched to the code paths our configuration runs, and the facts in §2 were checked by test
or by reading the pinned sources. No proof-of-concept inputs were built. CVE lists for libtiff and giflib were
not enumerated because their decoders are unreachable through the gate. Upstream descriptions of
CVE-2018-11212 disagree (NVD vs. Ubuntu); it is kept as "possible, DoS only".
