export { CircuitBreaker, DEFAULT_BREAKER, type BreakerOptions, type BreakerState } from "./breaker";
export { systemClock, type Clock, type TimerHandle } from "./clock";
export { orchestratorFacade } from "./facade";
export { Gate, type Release } from "./gate";
export { DEFAULT_DEADLINES, OcrOrchestrator, type OcrDeadlines, type OcrEngineLifecycle, type OcrEngineStatus, type OcrOrchestratorOptions, type OcrRegistrationOptions } from "./orchestrator";
export { currentPlatformProbe, detectOcrPlatform, type PlatformProbe } from "./platform";
export { ENGINE_DEADLINES, registerPlatformEngines, VISION_EMBEDS_TESSERACT_FALLBACK, type PlatformEngineDeps } from "./platformEngines";
export { LATENCY_EDGES_MS, localOcrStatsStorage, MAX_STAT_BUCKETS, MAX_STATS_BYTES, OCR_STATS_STORAGE_KEY, OcrStats, type OcrStatBucket, type OcrStatKey, type OcrStatsStorage, type OcrStatSummary } from "./stats";
export { visionDesktopEngine, visionHealth, visionOutputHealth, type VisionEngineDeps } from "./visionEngine";
