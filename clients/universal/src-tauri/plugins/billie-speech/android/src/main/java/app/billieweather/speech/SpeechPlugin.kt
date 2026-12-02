// On-device voice input for BillieWeather on Android: android.speech.SpeechRecognizer's
// ON-DEVICE recognizer (SpeechRecognizer.createOnDeviceSpeechRecognizer, Android 12 / API 31+).
//
// Privacy: the ordinary createSpeechRecognizer()/RecognizerIntent.EXTRA_PREFER_OFFLINE path is
// NOT used here, on purpose. EXTRA_PREFER_OFFLINE has always been a hint, not a guarantee — on a
// device or Android build where on-device recognition is not actually available, the ordinary
// recognizer silently falls back to sending audio to a cloud service, which this plugin must
// never do without saying so. isOnDeviceRecognitionAvailable() is instead an explicit, queryable
// guarantee; if it is false (API < 31, or a device without an on-device model installed),
// capability() reports false and the frontend never shows the mic button on this device, exactly
// as it would for a platform with no backend at all.
package app.billieweather.speech

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PermissionState

@InvokeArg
class LocaleArgs {
  var locale: String? = null
}

private val TERMINAL_STATES = setOf("done", "denied", "unsupported", "error", "cancelled")
private const val RECORD_AUDIO_ALIAS = "record_audio"

// NOT independently verified against the real Tauri Android plugin annotation processor (no
// Android SDK/Gradle in the environment that wrote this — see README's "Verification status").
// Modeled directly on Capacitor's Android plugin permission flow, which Tauri's mobile plugin
// bridge follows closely: a class-level `@TauriPlugin(permissions = [...])` declaration, a
// `getPermissionState`/`requestPermissionForAlias` pair on the base `Plugin`, and a
// `@PermissionCallback`-annotated method Tauri invokes once the OS permission dialog resolves.
@TauriPlugin(
  permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = RECORD_AUDIO_ALIAS)]
)
class SpeechPlugin(private val activity: android.app.Activity) : Plugin(activity) {
  private val main = Handler(Looper.getMainLooper())
  private val lock = Object()
  private var state = "idle"
  private var interim = ""
  private var finalText: String? = null
  private var errorCode: String? = null
  private var recognizer: SpeechRecognizer? = null
  private var pendingLocale: String? = null

  private fun onDeviceAvailable(context: Context): Boolean =
    Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

  @RequiresApi(31)
  private fun createOnDeviceRecognizer(): SpeechRecognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)

  @Command
  fun capability(invoke: Invoke) {
    val result = JSObject()
    result.put("available", onDeviceAvailable(activity))
    invoke.resolve(result)
  }

  @Command
  fun start(invoke: Invoke) {
    val args = try {
      invoke.parseArgs(LocaleArgs::class.java)
    } catch (ex: Exception) {
      invoke.reject("invalid_arguments")
      return
    }
    synchronized(lock) {
      if (state !in TERMINAL_STATES && state != "idle") {
        invoke.reject("already_active")
        return
      }
      if (!onDeviceAvailable(activity)) {
        state = "unsupported"
        invoke.reject("unsupported_platform")
        return
      }
      // Claim the slot now, before the (possibly async, possibly slow — the user has to tap a
      // system dialog) permission check below, so a second start() call made while that dialog is
      // still up is correctly rejected as "already_active" instead of racing in alongside it.
      state = "listening"
      pendingLocale = args.locale
    }
    if (getPermissionState(RECORD_AUDIO_ALIAS) != PermissionState.GRANTED) {
      // The OS prompt (or an immediate denial, if the user already said no and checked "don't ask
      // again") resolves via onRecordAudioPermission below; startListening() itself is deferred
      // until then, so the recognizer never opens the microphone before Android has granted it.
      requestPermissionForAlias(RECORD_AUDIO_ALIAS, invoke, "onRecordAudioPermission")
      return
    }
    beginListening(args.locale)
    // Matches the macOS/iOS contract: resolve immediately ("listening" accepted); progress and
    // the eventual result surface through poll(), not this promise.
    invoke.resolve()
  }

  @PermissionCallback
  private fun onRecordAudioPermission(invoke: Invoke) {
    if (getPermissionState(RECORD_AUDIO_ALIAS) != PermissionState.GRANTED) {
      synchronized(lock) { state = "denied"; pendingLocale = null }
      invoke.reject("denied")
      return
    }
    val locale = synchronized(lock) { val l = pendingLocale; pendingLocale = null; l }
    beginListening(locale)
    invoke.resolve()
  }

  private fun beginListening(locale: String?) {
    synchronized(lock) {
      state = "listening"
      interim = ""
      finalText = null
      errorCode = null
    }
    // SpeechRecognizer must be created and used on the main thread. onDeviceAvailable() in start()
    // already required SDK_INT >= 31 before this point; the explicit check is repeated here too so
    // the on-device-only API call below is never reachable without it.
    main.post {
      if (Build.VERSION.SDK_INT < 31) return@post
      val speechRecognizer = createOnDeviceRecognizer()
      synchronized(lock) { recognizer = speechRecognizer }
      speechRecognizer.setRecognitionListener(listener())
      val recognizerIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale ?: "en-US")
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      }
      speechRecognizer.startListening(recognizerIntent)
    }
  }

  @Command
  fun stop(invoke: Invoke) {
    val active: SpeechRecognizer?
    synchronized(lock) {
      active = if (state == "listening") recognizer else null
      if (state == "listening") state = "processing"
    }
    // stopListening() asks the recognizer to finalize whatever audio it already captured, the
    // same intent as macOS/iOS `stop` (endAudio()).
    main.post { active?.stopListening() }
    invoke.resolve()
  }

  @Command
  fun cancel(invoke: Invoke) {
    val active: SpeechRecognizer?
    synchronized(lock) {
      active = if (state == "listening" || state == "processing") recognizer else null
      if (active != null) state = "cancelled"
    }
    if (active != null) main.post { active.cancel(); active.destroy() }
    invoke.resolve()
  }

  @Command
  fun poll(invoke: Invoke) {
    val result = JSObject()
    synchronized(lock) {
      result.put("state", state)
      result.put("interim", interim)
      finalText?.let { result.put("final", it) }
      errorCode?.let { result.put("error", it) }
      if (state in TERMINAL_STATES) {
        state = "idle"
        interim = ""
        finalText = null
        errorCode = null
      }
    }
    invoke.resolve(result)
  }

  override fun onDestroy() {
    synchronized(lock) { recognizer }?.let { main.post { it.destroy() } }
    super.onDestroy()
  }

  private fun listener(): RecognitionListener = object : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) {}
    override fun onBeginningOfSpeech() {}
    override fun onRmsChanged(rmsdB: Float) {}
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() {}

    override fun onPartialResults(partialResults: Bundle) {
      val text = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
      if (text != null) synchronized(lock) { interim = text }
    }

    override fun onResults(results: Bundle) {
      val text = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: ""
      synchronized(lock) {
        finalText = text
        interim = text
        state = "done"
      }
      teardown()
    }

    override fun onError(error: Int) {
      synchronized(lock) {
        // SpeechRecognizer reports a deliberate cancel() as ERROR_CLIENT too; do not override a
        // state this plugin already set to "cancelled".
        if (state != "cancelled") {
          state = if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) "denied" else "error"
          errorCode = "recognition_failed"
        }
      }
      teardown()
    }

    override fun onEvent(eventType: Int, params: Bundle?) {}

    private fun teardown() {
      val finished: SpeechRecognizer?
      synchronized(lock) { finished = recognizer; recognizer = null }
      main.post { finished?.destroy() }
    }
  }
}
