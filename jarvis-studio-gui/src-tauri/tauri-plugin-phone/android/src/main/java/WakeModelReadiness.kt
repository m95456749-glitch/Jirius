package com.jarvis.phone

/** Emits model-ready only after the model/recognizer factory has returned successfully. */
internal object WakeModelReadiness {
    fun <T> initialize(factory: () -> T, ready: () -> Unit): T {
        val model = factory()
        ready()
        return model
    }
}
