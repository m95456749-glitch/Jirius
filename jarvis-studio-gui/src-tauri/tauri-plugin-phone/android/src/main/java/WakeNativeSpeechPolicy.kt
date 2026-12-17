package com.jarvis.phone

/**
 * Preconditions for the service-owned zero-touch recognizer started right after the
 * local «جانم»: the same consent, provider and permission rules as
 * PhonePlugin.nativeSpeech, decided natively so a locked screen or a swiped task never
 * waits for a WebView round-trip before SpeechRecognizer.startListening().
 */
internal object WakeNativeSpeechPolicy {
    const val CONSENT = "audio-transcription-v1"
    const val LANGUAGE = "fa"
    /** True when the selected transcription provider routes native STT locally (the
     *  on-device Android recognizer), NOT to a cloud provider that would upload audio. */
    fun localProvider(provider: String?) = provider == "android"
    fun eligible(consent: String?, provider: String?, recordAudioGranted: Boolean, recognizerAvailable: Boolean): Boolean =
        consent == CONSENT && localProvider(provider) && recordAudioGranted && recognizerAvailable
    fun sessionId(seq: Int) = "wake-$seq"
}
