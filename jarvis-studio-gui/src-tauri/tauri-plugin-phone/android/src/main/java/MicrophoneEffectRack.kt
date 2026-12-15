package com.jarvis.phone

/** Independently owned optional hardware effects; one broken vendor preset must
 * not skip the rest. No software gain, clipping, extra mic, or processing thread. */
internal interface MicrophoneEffect {
    fun enable(): Boolean
    fun release()
}

internal class MicrophoneEffectRack(private val unavailable: (String) -> Unit = {}) {
    private val active = mutableListOf<MicrophoneEffect>()

    fun attach(name: String, create: () -> MicrophoneEffect?) {
        var candidate: MicrophoneEffect? = null
        try {
            candidate = create()
            if (candidate == null || !candidate.enable()) {
                val refused = candidate
                candidate = null
                refused?.release()
                unavailable(name)
                return
            }
            active.add(candidate)
        } catch (_: RuntimeException) {
            try { candidate?.release() } catch (_: RuntimeException) { }
            unavailable(name)
        }
    }

    fun release() {
        active.forEach { try { it.release() } catch (_: RuntimeException) { } }
        active.clear()
    }
}
