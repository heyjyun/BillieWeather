// Deadlines and cancellation for the Android OCR plugin (QA D-05), kept free of Android and ML Kit
// classes so it can be unit-tested on a plain JVM (src/test/.../OcrJobsTest.kt).
//
// Every recognition is a job:
// - it has a deadline counted from the moment the call arrived, so a job that waited in the queue
//   past its deadline never starts;
// - it is settled exactly once: by the worker with the result, by the watchdog at the deadline
//   (`ocr_timeout`), by `cancel` (`cancelled`), or at admission when the queue is full (`ocr_busy`);
// - stopping it runs its stop action at once (the plugin interrupts the worker and closes the ML Kit
//   recognizer, which makes the pending ML Kit task fail), so native work does not run on unseen.
package app.billieweather.ocr

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/** Why a job ended without a result from the worker. Values are the contract's `native` codes. */
enum class StopReason(val native: String) {
  TIMEOUT("ocr_timeout"),
  CANCELLED("cancelled"),
  BUSY("ocr_busy"),
  SHUTDOWN("engine_unavailable"),
}

object OcrLimits {
  /** Used when the caller sends no deadline (the plain `recognize` command). */
  const val DEFAULT_TIMEOUT_MS = 25_000L
  const val MIN_TIMEOUT_MS = 1_000L
  const val MAX_TIMEOUT_MS = 120_000L
  /** Jobs allowed to wait behind the running one; more are answered `ocr_busy` at once. */
  const val MAX_WAITING = 4

  fun clampTimeout(requested: Long?): Long =
    (requested ?: DEFAULT_TIMEOUT_MS).coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
}

/**
 * One recognition. `settle` delivers either the worker's result or a stop, whichever comes first;
 * later attempts return false and are dropped.
 */
class OcrJob(
  val id: String?,
  val page: Int,
  private val deadlineNanos: Long,
  private val deliver: (result: Any?, stop: StopReason?) -> Unit,
) {
  private val lock = Any()
  private val settled = AtomicBoolean(false)
  @Volatile private var stopReason: StopReason? = null
  private val stopActions = mutableListOf<() -> Unit>()

  val isStopped: Boolean get() = stopReason != null
  val reason: StopReason? get() = stopReason
  val isSettled: Boolean get() = settled.get()

  /** Milliseconds left before the deadline (negative when it has passed). */
  fun remainingMs(nowNanos: Long): Long = (deadlineNanos - nowNanos) / 1_000_000

  /**
   * Registers what stops the native work of this job (interrupt the worker, close the recognizer).
   * Runs at once if the job was already stopped.
   */
  fun onStop(action: () -> Unit) {
    val runNow = synchronized(lock) {
      if (stopReason != null) true else { stopActions.add(action); false }
    }
    if (runNow) runQuietly(action)
  }

  /** Stops the job: answers the caller now with `reason` and stops its native work. */
  fun stop(reason: StopReason): Boolean {
    val actions = synchronized(lock) {
      if (stopReason != null) return false
      stopReason = reason
      stopActions.toList().also { stopActions.clear() }
    }
    val delivered = settle(null, reason)
    for (action in actions) runQuietly(action)
    return delivered
  }

  /** The worker's result; false when the job was already answered (stopped). */
  fun complete(result: Any?): Boolean = if (isStopped) false else settle(result, null)

  private fun settle(result: Any?, stop: StopReason?): Boolean {
    if (!settled.compareAndSet(false, true)) return false
    deliver(result, stop)
    return true
  }

  private fun runQuietly(action: () -> Unit) {
    try {
      action()
    } catch (ignored: Throwable) {
      // A stop action must never prevent the others from running.
    }
  }
}

/** The jobs not yet answered, for `cancel` (by id, or all) and for shutdown. */
class OcrJobRegistry {
  private val jobs = ConcurrentHashMap.newKeySet<OcrJob>()

  fun add(job: OcrJob) {
    jobs.add(job)
  }

  fun remove(job: OcrJob) {
    jobs.remove(job)
  }

  val size: Int get() = jobs.size

  /** Stops the job with this id, or every job when `id` is null. Returns how many were stopped. */
  fun stop(id: String?, reason: StopReason): Int {
    var count = 0
    for (job in jobs.toList()) {
      if (id != null && job.id != id) continue
      if (job.stop(reason)) count += 1
      jobs.remove(job)
    }
    return count
  }
}
