// JVM unit tests for the deadline/cancellation core of the Android OCR plugin (QA D-05).
// Run: ./gradlew :tauri-plugin-billie-ocr:testDebugUnitTest (needs the Android SDK; not run on the
// machine where this was written, see docs/handoff/ocr/agent-f4-platforms.md).
package app.billieweather.ocr

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OcrJobsTest {
  private class Delivered {
    val results = mutableListOf<Pair<Any?, StopReason?>>()
  }

  private fun job(id: String? = "a", deadlineNanos: Long = Long.MAX_VALUE, delivered: Delivered = Delivered()) =
    OcrJob(id, 1, deadlineNanos) { result, stop -> synchronized(delivered) { delivered.results.add(result to stop) } }

  @Test
  fun aStopAnswersOnceAndRunsEveryStopAction() {
    val delivered = Delivered()
    val job = job(delivered = delivered)
    val actions = AtomicInteger()
    job.onStop { actions.incrementAndGet() }
    job.onStop { throw IllegalStateException("must not stop the others") }
    job.onStop { actions.incrementAndGet() }

    assertTrue(job.stop(StopReason.TIMEOUT))
    assertFalse(job.stop(StopReason.CANCELLED))
    assertFalse(job.complete("late result"))
    assertEquals(listOf<Pair<Any?, StopReason?>>(null to StopReason.TIMEOUT), delivered.results)
    assertEquals(2, actions.get())
    assertEquals(StopReason.TIMEOUT, job.reason)
  }

  @Test
  fun aResultAnswersOnceAndALaterStopDoesNotAnswerAgain() {
    val delivered = Delivered()
    val job = job(delivered = delivered)
    assertTrue(job.complete("result"))
    assertFalse(job.stop(StopReason.CANCELLED))
    assertEquals(listOf<Pair<Any?, StopReason?>>("result" to null), delivered.results)
  }

  @Test
  fun aStopActionRegisteredAfterTheStopRunsAtOnce() {
    val job = job()
    job.stop(StopReason.CANCELLED)
    val ran = AtomicInteger()
    job.onStop { ran.incrementAndGet() }
    assertEquals(1, ran.get())
  }

  @Test
  fun remainingTimeCountsFromTheDeadline() {
    val job = job(deadlineNanos = TimeUnit.SECONDS.toNanos(10))
    assertEquals(4_000L, job.remainingMs(TimeUnit.SECONDS.toNanos(6)))
    assertTrue(job.remainingMs(TimeUnit.SECONDS.toNanos(11)) < 0)
  }

  @Test
  fun timeoutsAreClamped() {
    assertEquals(OcrLimits.DEFAULT_TIMEOUT_MS, OcrLimits.clampTimeout(null))
    assertEquals(OcrLimits.MIN_TIMEOUT_MS, OcrLimits.clampTimeout(1))
    assertEquals(OcrLimits.MAX_TIMEOUT_MS, OcrLimits.clampTimeout(10_000_000))
    assertEquals(5_000L, OcrLimits.clampTimeout(5_000))
  }

  @Test
  fun theRegistryStopsOneJobByIdOrAll() {
    val registry = OcrJobRegistry()
    val a = job("a")
    val b = job("b")
    val c = job(null)
    listOf(a, b, c).forEach(registry::add)
    assertEquals(1, registry.stop("b", StopReason.CANCELLED))
    assertTrue(b.isStopped)
    assertFalse(a.isStopped)
    assertEquals(0, registry.stop("b", StopReason.CANCELLED))
    assertEquals(2, registry.stop(null, StopReason.SHUTDOWN))
    assertEquals(StopReason.SHUTDOWN, a.reason)
    assertEquals(0, registry.size)
    assertNull(job("d").reason)
  }

  @Test
  fun concurrentStopAndCompleteAnswerExactlyOnce() {
    val pool = Executors.newFixedThreadPool(4)
    try {
      repeat(500) {
        val delivered = Delivered()
        val job = job(delivered = delivered)
        val go = CountDownLatch(1)
        val done = CountDownLatch(3)
        pool.execute { go.await(); job.complete("r"); done.countDown() }
        pool.execute { go.await(); job.stop(StopReason.TIMEOUT); done.countDown() }
        pool.execute { go.await(); job.stop(StopReason.CANCELLED); done.countDown() }
        go.countDown()
        assertTrue(done.await(5, TimeUnit.SECONDS))
        assertEquals(1, delivered.results.size)
      }
    } finally {
      pool.shutdownNow()
    }
  }
}
