package com.jarvis.phone

import android.content.Context

/** JNI-free wake decoder for host-JVM tests: never hears a wake phrase, never loads libvosk.
 *  Creation is recorded so tests can prove the rearm reached the engine and then AudioRecord. */
internal class FakeWakeEngine(@Suppress("UNUSED_PARAMETER") context: Context) : WakeEngine {
    init { FakeMic.mark("WAKE_ENGINE_CREATED") }
    override fun accept(chunk: ShortArray): Boolean = false
    override fun reset() {}
    override fun close() {}
}
