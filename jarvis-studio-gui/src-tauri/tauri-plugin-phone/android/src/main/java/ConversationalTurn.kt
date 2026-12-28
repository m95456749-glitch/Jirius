package com.jarvis.phone

/**
 * The explicit conversation states, kept small and pure so the turn-taking rules are
 * unit-testable without a microphone or an AudioTrack.
 *
 *   IDLE       – nothing owned; wake word or a tap may start a conversation.
 *   LISTENING  – the user is being recorded (or about to be).
 *   THINKING   – the turn is with the model.
 *   SPEAKING   – NEX is audibly talking through AudioTrack.
 *   AWAITING   – NEX finished a reply in an active conversation: wait a short grace window
 *                for the user's next turn before dropping back to wake-word loops.
 */
enum class ConversationState { IDLE, LISTENING, THINKING, SPEAKING, AWAITING }

/** What one VAD tick decided. */
enum class VadEvent { NONE, SPEECH_STARTED, SPEECH_ENDED, BARGE_IN }

/**
 * Energy VAD with a learned room floor and a barge-in echo guard.
 *
 * Echo guard rationale: when NEX speaks, the mic hears its own speaker. A barge-in is
 * only accepted once the level clears BOTH an absolute speech threshold AND a larger
 * margin above the room floor than ordinary speech needs, and has held for a minimum
 * run of frames. The floor adapts only on quiet frames, so NEX's own voice raises the
 * bar instead of lowering it. This is a *software* guard layered on top of the hardware
 * AEC/NS the AndroidBargeInMonitor attaches; neither is claimed to be perfect on every
 * phone, and a false trigger stays bounded (it can only cut off a reply, never act).
 *
 * Pure JVM — no Android imports. Reads nothing but the floats it is given.
 */
class EnergyVad(
    /** Minimum absolute RMS (0..1) to count as speech at all. */
    private val minSpeechRms: Float = 0.020f,
    /** Speech must exceed the room floor by this multiple. */
    private val floorRatio: Float = 2.6f,
    /** While NEX speaks, speech must exceed the floor by a larger multiple to barge in. */
    private val bargeRatio: Float = 3.4f,
    /** Consecutive loud ms required to start speech / barge in. */
    private val speechRunMs: Int = 160,
    /** Quiet ms after speech that ends an utterance. */
    private val endSilenceMs: Int = 900,
) {
    private var floor = 0.008f
    private var calibratedMs = 0
    private var loudRunMs = 0
    private var quietMs = 0
    private var speechActive = false

    /** RMS of a signed-16-bit mono chunk, normalized to 0..1. */
    fun rms(samples: ShortArray, length: Int = samples.size): Float {
        if (length <= 0) return 0f
        var sum = 0.0
        for (i in 0 until length) {
            val v = samples[i] / 32768.0
            sum += v * v
        }
        return kotlin.math.sqrt(sum / length).toFloat()
    }

    fun rms(pcm16: ByteArray, length: Int = pcm16.size): Float {
        val frames = length / 2
        if (frames <= 0) return 0f
        var sum = 0.0
        for (i in 0 until frames) {
            val lo = pcm16[i * 2].toInt() and 0xff
            val hi = pcm16[i * 2 + 1].toInt()
            val sample = (((hi shl 8) or lo).toShort()) / 32768.0
            sum += sample * sample
        }
        return kotlin.math.sqrt(sum / frames).toFloat()
    }

    /** Re-learn the room floor (call when the mic opens or after a long silence). */
    fun reset() {
        floor = 0.008f
        calibratedMs = 0
        loudRunMs = 0
        quietMs = 0
        speechActive = false
    }

    /** True after SPEECH_STARTED until SPEECH_ENDED. */
    val inSpeech: Boolean get() = speechActive

    /** The room floor currently in use; exposed for diagnostics/tests. */
    val roomFloor: Float get() = floor

    /**
     * Advance by one frame. [rms] is normalized 0..1; [ms] is the frame's duration;
     * [speakingNow] tells the VAD whether NEX is producing audio this frame (the echo
     * guard). Returns the event this frame caused, if any.
     */
    fun tick(rms: Float, ms: Int, speakingNow: Boolean): VadEvent {
        if (!rms.isFinite() || ms <= 0) return VadEvent.NONE
        // Calibrate the room floor over the first ~320 ms (quiet frames only).
        if (calibratedMs < 320) {
            if (rms > 0f) {
                floor = (floor * 0.7f + rms * 0.3f).coerceIn(0.004f, 0.040f)
                calibratedMs += ms
            }
            return VadEvent.NONE
        }
        if (speakingNow && !speechActive) {
            // Echo-guarded barge-in: only a fresh voice that clears the higher bar for
            // a sustained run counts. NEX's own speaker output stays below it.
            val threshold = maxOf(minSpeechRms, floor * bargeRatio)
            loudRunMs = if (rms > threshold) loudRunMs + ms else 0
            quietMs = 0
            if (loudRunMs >= speechRunMs) {
                loudRunMs = 0
                speechActive = true
                return VadEvent.BARGE_IN
            }
            return VadEvent.NONE
        }
        val threshold = maxOf(minSpeechRms, floor * floorRatio)
        val loud = rms > threshold
        if (!loud) floor = (floor * 0.98f + rms * 0.02f).coerceIn(0.004f, 0.040f)
        if (!speechActive) {
            loudRunMs = if (loud) loudRunMs + ms else 0
            if (loudRunMs >= speechRunMs) {
                loudRunMs = 0
                quietMs = 0
                speechActive = true
                return VadEvent.SPEECH_STARTED
            }
            return VadEvent.NONE
        }
        quietMs = if (loud) 0 else quietMs + ms
        if (quietMs >= endSilenceMs) {
            speechActive = false
            loudRunMs = 0
            quietMs = 0
            return VadEvent.SPEECH_ENDED
        }
        return VadEvent.NONE
    }
}

/**
 * The turn-taking controller. It owns the conversation state and the rules that move
 * between states, so both the native monitor and the JS side make the same decisions.
 * Pure JVM.
 */
class TurnTakingState(
    /** How long to wait for the user's next turn after NEX finishes speaking. */
    private val awaitingGraceMs: Long = 8_000L,
    /** Maximum turns in one continuous conversation before dropping to wake-word only. */
    private val maxTurns: Int = 20,
) {
    @Volatile var state: ConversationState = ConversationState.IDLE
        private set
    @Volatile private var lastTransitionAtMs: Long = 0L
    private var turnCount = 0

    val turns: Int get() = turnCount

    fun onUserConfirms(nowMs: Long) {
        // A tap, wake word, or a real barge-in starts/continues a conversation.
        if (state == ConversationState.IDLE || state == ConversationState.AWAITING) {
            if (state == ConversationState.IDLE) turnCount = 0
            turnCount += 1
        }
        state = ConversationState.LISTENING
        lastTransitionAtMs = nowMs
    }

    fun onSpeechStarted(nowMs: Long): ConversationState {
        state = ConversationState.LISTENING
        lastTransitionAtMs = nowMs
        return state
    }

    fun onSpeechEnded(nowMs: Long): ConversationState {
        state = ConversationState.THINKING
        lastTransitionAtMs = nowMs
        return state
    }

    fun onSpeakingStarted(nowMs: Long): ConversationState {
        state = ConversationState.SPEAKING
        lastTransitionAtMs = nowMs
        return state
    }

    /**
     * Called when AudioTrack finishes a reply. If the conversation is still active and
     * below the turn ceiling, wait for the user (AWAITING); otherwise fall back to IDLE
     * so the wake-word service resumes instead of an endless loop.
     */
    fun onSpeakingFinished(nowMs: Long): ConversationState {
        if (turnCount >= maxTurns) {
            state = ConversationState.IDLE
            turnCount = 0
        } else {
            state = ConversationState.AWAITING
        }
        lastTransitionAtMs = nowMs
        return state
    }

    /** Barge-in: the user cut NEX off. Immediately listen again without a wake word. */
    fun onBargeIn(nowMs: Long): ConversationState {
        state = ConversationState.LISTENING
        lastTransitionAtMs = nowMs
        return state
    }

    /**
     * Called on a timer tick while AWAITING: true once the grace window has passed with
     * no user turn, meaning the conversation is over and the wake listener may return.
     */
    fun awaitingExpired(nowMs: Long): Boolean =
        state == ConversationState.AWAITING && nowMs - lastTransitionAtMs >= awaitingGraceMs

    /** True when a new reply may be spoken without an explicit wake. */
    val conversationActive: Boolean
        get() = state == ConversationState.LISTENING || state == ConversationState.THINKING ||
            state == ConversationState.SPEAKING || state == ConversationState.AWAITING

    fun reset(nowMs: Long = 0L) {
        state = ConversationState.IDLE
        turnCount = 0
        lastTransitionAtMs = nowMs
    }
}
