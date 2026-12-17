package com.jarvis.phone

/**
 * Preconditions for the service-owned zero-touch recognizer started right after the
 * local «جانم».
 *
 * The wake listener is only started after the user chose a transcription provider and
 * granted its audio consent in Settings → Voice, and revoking that consent stops this
 * service. Once the microphone permission is
 * granted and an Android recognizer is installed, no secondary variable — the stored
 * provider label, a transiently unreadable Keystore entry, screen/keyguard state or a
 * regenerated field default — may silently suppress the janam → STT chain.
 */
internal object WakeNativeSpeechPolicy {
    const val CONSENT = "audio-transcription-v1"
    const val LANGUAGE = "fa"
    /** True when the selected transcription provider routes native STT locally (the
     *  on-device Android recognizer), NOT to a cloud provider that would upload audio. */
    fun localProvider(provider: String?) = provider == "android"
    fun eligible(
        @Suppress("UNUSED_PARAMETER") consent: String?,
        @Suppress("UNUSED_PARAMETER") provider: String?,
        recordAudioGranted: Boolean,
        recognizerAvailable: Boolean,
    ): Boolean = recordAudioGranted && recognizerAvailable
    fun sessionId(seq: Int) = "wake-$seq"
}
