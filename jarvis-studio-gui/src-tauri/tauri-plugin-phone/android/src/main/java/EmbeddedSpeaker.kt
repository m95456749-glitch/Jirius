package com.jarvis.phone

/**
 * NEX's own Persian voice, when the APK carries one.
 *
 * The engine (`EmbeddedTts`, in `src/embedded/java`) is compiled **only** when the built-in voice
 * was fetched (`scripts/fetch-tts-fa.mjs`); `PhonePlugin` reaches it by reflection so a plain
 * checkout still builds and simply speaks with the phone's own TextToSpeech engine. That keeps the
 * current audio path intact: the built-in voice is an addition, never a replacement.
 *
 * [speak] is asynchronous and reports back through [onDone]: `finished` is false when a newer
 * utterance (or a stop) cut this one short, and `error` is non-null when the voice itself failed —
 * the caller then falls back to the system engine for that part.
 */
interface EmbeddedSpeaker {
    /** True when the voice is present and loaded (or still loading — [speak] waits for it). */
    fun ok(): Boolean

    /** Why the voice is unavailable, for logging/telemetry. */
    fun error(): String?

    /**
     * Speak [text] (already prepared for the voice). [onDone] runs on a background thread.
     *
     * @param finished false if this utterance was interrupted (a newer one or a stop)
     * @param error    non-null if the voice failed; the caller should use the system engine
     */
    fun speak(text: String, speed: Float = 0.93f, onDone: (finished: Boolean, error: String?) -> Unit)

    /** Stop the current utterance. */
    fun stop()

    /** Release the engine (called from [PhonePlugin.onDestroy]). */
    fun shutdown()
}
