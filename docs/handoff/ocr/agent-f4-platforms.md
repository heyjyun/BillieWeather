# Agent F4 handoff: cross-platform architecture and reliability (Stage F)

Label `claude-fc3986bc-f4`. Lead `claude-fc3986bc`. Task list: [OCR_STAGE_F.md](../../progress/OCR_STAGE_F.md).

## Checkpoint (2026-12-05, resumed on the new account)

Uncommitted, under my claims:
- Android: `OcrJobs.kt` (new, pure-Kotlin deadline/cancel core), `OcrPlugin.kt` (bounded queue, watchdog,
  `Tasks.await` with a timeout, recognizer closed on stop, `recognizeJob` + `cancel` commands),
  `src/test/.../OcrJobsTest.kt` (JUnit, not runnable here), `build.gradle.kts` (junit test dependency),
  `AndroidManifest.xml` (telemetry comment with the verified evidence).
- iOS: `OcrPlugin.swift` (job runner with deadlines, cancel, busy), `ocr-apple/BillieVisionOCR.swift`
  (optional `BillieVisionCancellation`, default nil, so macOS is unchanged).

Next: macOS harness for the Swift job logic, the JS side (`mobilePluginEngine` job id, deadline and cancel),
the opt-in `mlkit` engine family, the permission files for `recognize_job` / `cancel`, tests, docs.
