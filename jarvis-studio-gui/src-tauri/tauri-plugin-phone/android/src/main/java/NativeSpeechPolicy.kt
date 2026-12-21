package com.jarvis.phone

/** Shared hard bounds independent of vendor recognizer behavior. */
internal object NativeSpeechPolicy {
    const val COMPLETE_SILENCE_MS = 4500L
    const val POSSIBLY_COMPLETE_SILENCE_MS = 3500L
    const val MINIMUM_INPUT_MS = 6000L
    const val POST_SPEECH_WATCHDOG_MS = 9000L
    const val FOLLOW_UP_SILENCE_MS = 6000L
    const val FOLLOW_UP_WATCHDOG_MS = 8000L
    fun locale(language: String) = if (language == "en") "en-US" else "fa-IR"
    fun validateId(id: String) { require(id.isNotBlank() && id.length <= 100) }
    fun validatePcm(pcm: ByteArray, sdk: Int) {
        check(sdk >= 33) { "بازخوانی ضبط در Android قدیمی پشتیبانی نمی‌شود؛ Android Native را انتخاب کنید و دوباره صحبت کنید." }
        require(pcm.isNotEmpty() && pcm.size <= 2_000_000 && pcm.size % 2 == 0)
    }
}
