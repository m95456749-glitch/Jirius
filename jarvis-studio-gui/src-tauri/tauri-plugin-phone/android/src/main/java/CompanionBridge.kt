package com.jarvis.phone

/**
 * Pure response builders for the `companion` bridge command. Everything the Kotlin
 * `@Command companion` returns is assembled here as plain `Map<String, Any?>` so the
 * payload shape is unit-testable on the JVM (PhonePlugin.kt itself needs the Tauri
 * runtime). Keeping the JSON contract in one pure place also stops the plugin layer and
 * the JS layer drifting apart.
 */
object CompanionBridge {
    /** Actions accepted by the bridge. Anything else is rejected. */
    val ACTIONS: Set<String> = setOf("observe", "remember", "context", "state", "turn", "barge")

    /** Memory kinds accepted for a `remember`. Anything else becomes "fact". */
    val KINDS: Set<String> = setOf("name", "preference", "fact", "summary")

    fun kind(raw: String): String = if (raw in KINDS) raw else "fact"

    /** `observe` reply: the emotion reading, the prompt cue and the prosody for the reply. */
    fun observe(reading: EmotionReading, prosody: Prosody?, note: String): Map<String, Any?> = linkedMapOf(
        "ok" to true,
        "emotion" to reading.emotion.name.lowercase(),
        "intensity" to reading.intensity.toDouble(),
        "brevity" to reading.brevity,
        "note" to note,
        "prosody" to prosody?.let { linkedMapOf("rate" to it.rate, "pitch" to it.pitch, "volume" to it.volume) },
    )

    /** `state` reply: conversation state + thermal tier + resource policy. */
    fun state(
        state: ConversationState,
        conversationActive: Boolean,
        thermal: ThermalReading,
        policy: ResourcePolicy,
    ): Map<String, Any?> = linkedMapOf(
        "ok" to true,
        "state" to state.name.lowercase(),
        "conversationActive" to conversationActive,
        "thermalStatus" to thermal.thermalStatus,
        "batteryTempC" to thermal.batteryTempC?.toDouble(),
        "tier" to policy.tier,
        "pollingDelayMultiplier" to policy.pollingDelayMultiplier.toDouble(),
        "historyTurns" to policy.historyTurns,
        "allowPreviews" to policy.allowPreviews,
        "allowBackgroundSync" to policy.allowBackgroundSync,
        "allowWakeListening" to policy.allowWakeListening,
    )

    /** `turn` reply: the new state after a turn event and whether the grace window expired. */
    fun turn(state: ConversationState, awaitingExpired: Boolean): Map<String, Any?> = linkedMapOf(
        "ok" to true,
        "state" to state.name.lowercase(),
        "awaitingExpired" to awaitingExpired,
    )

    fun remember(ok: Boolean): Map<String, Any?> = linkedMapOf(
        "ok" to ok,
        "summary" to if (ok) "remembered" else "not stored",
    )

    fun context(block: String): Map<String, Any?> = linkedMapOf(
        "ok" to true,
        "context" to block,
    )

    fun barge(active: Boolean): Map<String, Any?> = linkedMapOf(
        "ok" to active,
        "active" to active,
    )

    fun error(message: String): Map<String, Any?> = linkedMapOf(
        "ok" to false,
        "summary" to message,
    )
}
