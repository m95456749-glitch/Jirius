package com.jarvis.phone

/** Shared hard bounds independent of vendor recognizer behavior. */
internal object NativeSpeechPolicy {
    const val COMPLETE_SILENCE_MS = 2800L
    const val POSSIBLY_COMPLETE_SILENCE_MS = 2200L
    const val MINIMUM_INPUT_MS = 30000L
    const val POST_SPEECH_WATCHDOG_MS = 9000L
    const val FOLLOW_UP_SILENCE_MS = 6000L
    const val FOLLOW_UP_WATCHDOG_MS = 8000L
    const val RECOGNIZER_BUSY_RETRY_DELAY_MS = 250L
    const val ERROR_AUDIO = 3
    const val ERROR_RECOGNIZER_BUSY = 8
    fun shouldRetryRecognizerStart(errorCode: Int, retryUsed: Boolean): Boolean =
        !retryUsed && (errorCode == ERROR_AUDIO || errorCode == ERROR_RECOGNIZER_BUSY)
    fun locale(language: String) = if (language == "en") "en-US" else "fa-IR"
    fun validateId(id: String) { require(id.isNotBlank() && id.length <= 100) }
    fun validatePcm(pcm: ByteArray, sdk: Int) {
        check(sdk >= 33) { "بازخوانی ضبط در Android قدیمی پشتیبانی نمی‌شود؛ Android Native را انتخاب کنید و دوباره صحبت کنید." }
        require(pcm.isNotEmpty() && pcm.size <= 2_000_000 && pcm.size % 2 == 0)
    }
}
