package com.jarvis.phone

/** Process-wide nonblocking microphone arbiter. Never wait for IO while holding
 * this monitor. Identity leases prevent an obsolete callback releasing a new owner. */
internal object MicrophoneOwnership {
    class Lease internal constructor(val owner: String)
    private var lease: Lease? = null
    private var conversation = false
    @Volatile private var nativeSttActive = false
    @Synchronized fun beginConversation() { conversation = true }
    @Synchronized fun endConversation() { conversation = false }
    /** Watchdog recovery after STT completion: clear the conversation latch and any
     * stale native-STT lease, but never steal an unrelated wake-word lease. */
    @Synchronized fun recoverConversation() {
        conversation = false
        if (lease?.owner == "native") {
            lease = null
            nativeSttActive = false
        }
    }
    @Synchronized fun canAcquireForWakeWord(): Boolean =
        !conversation && !nativeSttActive && lease == null
    @Synchronized fun acquireWake(): Lease? =
        if (!canAcquireForWakeWord()) null else Lease("wake").also { lease = it }
    @Synchronized fun acquireNative(): Lease? =
        if (nativeSttActive || lease != null) null else Lease("native").also {
            lease = it
            nativeSttActive = true
        }
    /** Only NativeSpeechSession clears this lockout when its recognizer turn terminates. */
    @Synchronized fun finishNativeStt(token: Lease?) {
        if (token != null && token.owner == "native" && lease === token) {
            nativeSttActive = false
            lease = null
        }
    }
    @Synchronized fun isNativeSttActive() = nativeSttActive
    @Synchronized fun release(token: Lease?) {
        if (token != null && token.owner != "native" && lease === token) lease = null
    }
    @Synchronized fun busy() = lease != null
    @Synchronized fun dormant() = conversation

    /** Unit-test cleanup: production sessions must release through their lease token. */
    @Synchronized fun reset() = releaseAll()
    @Synchronized fun resetForTesting() = releaseAll()
    @Synchronized fun releaseAll() {
        lease = null
        conversation = false
        nativeSttActive = false
    }
}
