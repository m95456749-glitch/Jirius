package com.jarvis.phone

/** The decoder surface WakeWordManager drives. Production: PersianWakeSpotter (on-device Vosk).
 *  Tests substitute a JNI-free engine through WakeWordService's test factory. */
internal interface WakeEngine : AutoCloseable {
    fun accept(chunk: ShortArray): Boolean
    fun reset()
}
