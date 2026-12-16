package com.jarvis.phone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The conversational engine: one object that owns the conversational turn state, the
 * on-device emotional reading of the user's words, the persistent companion memory and
 * the thermal-aware resource policy. It is the single place the native voice pipeline
 * asks "what is the user feeling, what should I remember, what prosody should Dilara use,
 * and how should I back off if the phone is hot".
 *
 * Pure orchestration with an Android-free core: everything below runs off the main
 * thread on Dispatchers.IO (Room + memory) or Dispatchers.Default (VAD math), so no strict
 * mode / ANR risk. Every public entry point is guarded and bounded.
 */
class ConversationalEngine(
    private val context: android.content.Context,
) {
    companion object {
        private const val TAG = "NexConvo"
        /** Summaries are short; we keep at most this many in the persistent store. */
        private const val MAX_SUMMARIES = 12
        private const val MAX_FACTS = 32
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val thermal = AndroidThermalMonitor(context)
    private val databaseLazy = lazy { CompanionMemoryDatabase.get(context) }
    private val database by databaseLazy
    private val turns = TurnTakingState()
    private val vad = EnergyVad()
    @Volatile private var lastReading: EmotionReading = EmotionReading.NEUTRAL
    @Volatile private var lastProsody: Prosody? = null
    private var bargeMonitor: AndroidBargeInMonitor? = null
    @Volatile private var job: Job? = null
    /** Monotonic count of confirmed barge-ins; JS polls `state` and compares. */
    private val bargeCounter = java.util.concurrent.atomic.AtomicLong(0)
    @Volatile private var bargeStartedAtMs: Long = 0L

    /** How many barges have been confirmed since the engine started. */
    val bargeCount: Long get() = bargeCounter.get()

    /** True when a barge was confirmed within the short window a caller can act on. */
    fun bargePending(nowMs: Long): Boolean = bargeStartedAtMs > 0 && nowMs - bargeStartedAtMs <= 3_000L

    /** Clear the pending-barge signal once the caller has stopped AudioTrack. */
    fun clearBarge() { bargeStartedAtMs = 0L }

    /** The current thermal-aware policy. Refreshed on demand; never throws. */
    fun policy(): ResourcePolicy = try {
        thermal.policy()
    } catch (_: Throwable) {
        ResourcePolicy.NORMAL
    }

    /** The latest thermal reading for diagnostics. Never throws. */
    fun thermalReading(): ThermalReading = try {
        thermal.reading()
    } catch (_: Throwable) {
        ThermalReading.UNKNOWN
    }

    /** Current conversation state (read from any thread; [TurnTakingState] is volatile). */
    val state: ConversationState get() = turns.state
    val conversationActive: Boolean get() = turns.conversationActive

    /** Read the user's utterance and remember the derived emotion/prosody for the reply. */
    fun observeUserText(text: String): EmotionReading {
        val reading = EmotionDetector.detect(text)
        lastReading = reading
        lastProsody = ProsodyProfile.forReading(reading)
        return reading
    }

    /** The prosody for the reply to the utterance last passed to [observeUserText]. */
    fun prosodyFor(): Prosody? = lastProsody

    /** The last detected emotion reading. */
    fun reading(): EmotionReading = lastReading

    /**
     * The conversational cue note to append to the model request for the last reading.
     * Empty for a plain neutral turn. Kept tiny so the prompt stays cacheable.
     */
    fun conversationalPromptNote(): String = try {
        CompanionPersona.promptNote(lastReading)
    } catch (_: Throwable) {
        ""
    }

    /**
     * Remember durable things the user said: a name, a preference, or a short summary.
     * Runs off the main thread; policy-aware (background sync is skipped when the device
     * is hot) and failure-bounded (a storage problem must never break a turn).
     */
    suspend fun remember(text: String, kind: String): Boolean = withContext(Dispatchers.IO) {
        val clean = text.trim()
        if (clean.isEmpty()) return@withContext false
        val policy = policy()
        // Facts the user explicitly shares are always kept; summaries/background sync
        // pause when the device is throttled to keep the database quiet.
        if (kind == "summary" && !policy.allowBackgroundSync) return@withContext false
        try {
            val dao = database.memories()
            val normalized = MemoryCompactor.normalize(clean)
            val existing = dao.find(normalized)
            val entity = if (existing != null) {
                existing.copy(text = MemoryCompactor.clip(clean), updatedAtMs = System.currentTimeMillis(), hits = existing.hits + 1)
            } else {
                CompanionMemoryEntity(
                    normalized = normalized,
                    text = MemoryCompactor.clip(clean),
                    kind = kind,
                    updatedAtMs = System.currentTimeMillis(),
                    hits = 1,
                )
            }
            dao.upsert(entity)
            val cap = if (kind == "summary") MAX_SUMMARIES else MAX_FACTS
            dao.trimTo(cap)
            true
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "remember failed", error)
            false
        }
    }

    /**
     * The compact memory block to inject into the model context for [query]. Reads only
     * the few most relevant rows, honours the thermal context trim, and is bounded to
     * [MemoryCompactor.MAX_CONTEXT_CHARS].
     */
    suspend fun memoryContext(query: String): String = withContext(Dispatchers.IO) {
        try {
            val policy = policy()
            val limit = if (policy.tier == "normal") MemoryCompactor.MAX_ITEMS else 4
            val rows = database.memories().recent(40)
            val items = rows.map { MemoryItem(it.text, it.kind, it.updatedAtMs) }
            val selected = MemoryCompactor.select(items, query, System.currentTimeMillis(), limit)
            MemoryCompactor.contextBlock(selected)
        } catch (error: Throwable) {
            android.util.Log.w(TAG, "memoryContext failed", error)
            ""
        }
    }

    /** Persist a short summary of one completed turn, when the policy allows it. */
    suspend fun recordTurnSummary(userText: String, replyText: String) {
        val summary = buildTurnSummary(userText, replyText)
        if (summary.isNotEmpty()) remember(summary, "summary")
    }

    // ── Turn-taking hooks (called by the native pipeline) ────────────────────────

    /** Every turn hook returns the resulting state so callers can branch on it directly. */
    fun onWakeOrTap(nowMs: Long): ConversationState {
        turns.onUserConfirms(nowMs)
        return turns.state
    }
    fun onSpeechStarted(nowMs: Long): ConversationState = turns.onSpeechStarted(nowMs)
    fun onSpeechEnded(nowMs: Long): ConversationState = turns.onSpeechEnded(nowMs)
    fun onSpeakingStarted(nowMs: Long): ConversationState = turns.onSpeakingStarted(nowMs)
    fun onSpeakingFinished(nowMs: Long): ConversationState = turns.onSpeakingFinished(nowMs)
    fun onBargeIn(nowMs: Long): ConversationState = onBarge(nowMs)
    /** A confirmed barge: counts it, marks it pending for pollers, and leaves SPEAKING. */
    fun onBarge(nowMs: Long): ConversationState {
        bargeCounter.incrementAndGet()
        bargeStartedAtMs = nowMs
        return turns.onBargeIn(nowMs)
    }
    fun awaitingExpired(nowMs: Long) = turns.awaitingExpired(nowMs)

    /**
     * Start listening for a barge-in while NEX is speaking. Requires a recording
     * permission; if the hardware refuses, the failure is reported through [onError]
     * and the reply keeps playing. The current thermal policy gates the background work.
     */
    fun startBargeIn(
        onBarge: () -> Unit,
        onSpeechStarted: () -> Unit = {},
        onSpeechEnded: () -> Unit = {},
        onError: (String) -> Unit = {},
    ): Boolean {
        stopBargeIn()
        if (!policy().allowPreviews && !policy().allowBackgroundSync) {
            // Throttled: skip the always-on barge monitor to stay cool.
            return false
        }
        val monitor = AndroidBargeInMonitor(
            context = context,
            onBargeIn = {
                onBarge(nowMs = android.os.SystemClock.elapsedRealtime())
            },
            onSpeechStarted = onSpeechStarted,
            onSpeechEnded = onSpeechEnded,
            onError = onError,
            speakingNow = { true },
        )
        if (!monitor.start()) return false
        bargeMonitor = monitor
        return true
    }

    fun stopBargeIn() {
        val monitor = bargeMonitor
        bargeMonitor = null
        try { monitor?.stop() } catch (error: Throwable) {
            android.util.Log.w(TAG, "stopBargeIn failed", error)
        }
    }

    /**
     * One VAD tick for the always-on conversation listening path (not barge-in). Uses
     * the policy to bound how often the caller should poll and reports the event.
     */
    fun vadTick(rms: Float, ms: Int, speakingNow: Boolean): VadEvent =
        vad.tick(rms, ms, speakingNow)

    /** Recommended delay in ms between wake-word/VAD polls at the current thermal tier. */
    fun pollDelay(baseMs: Long): Long = ThermalGuard.scaleDelay(baseMs, policy())

    /**
     * Stop everything and release the audio database handle deterministically. Never
     * opens the Room database just to close it: only a database that was actually
     * created is closed.
     */
    fun shutdown() {
        stopBargeIn()
        try {
            if (databaseLazy.isInitialized()) {
                val db = databaseLazy.value
                scope.launch { try { db.close() } catch (_: Throwable) { } }
            }
        } catch (_: Throwable) { }
        try { scope.coroutineContext[Job]?.cancel() } catch (_: Throwable) { }
    }

    /** Start a background job that records a completed turn; returns the job for tests. */
    fun recordTurnSummaryAsync(userText: String, replyText: String): Job =
        scope.launch { recordTurnSummary(userText, replyText) }

    /** Wait for pending background work (tests / shutdown). */
    suspend fun awaitIdle() {
        job?.cancelAndJoin()
    }

    private fun buildTurnSummary(userText: String, replyText: String): String {
        val user = MemoryCompactor.clip(userText)
        val reply = MemoryCompactor.clip(replyText)
        if (user.isEmpty()) return ""
        return "User said: $user" + (if (reply.isNotEmpty()) " | NEX replied: $reply" else "")
    }
}
