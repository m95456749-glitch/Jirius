package com.jarvis.phone

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File

/** One local decoder fed by the EXISTING 16 kHz AudioRecord, never a second mic,
 * network recognizer or polling loop. Owned exclusively by the inference coroutine. */
internal class PersianWakeSpotter(context: Context) : WakeEngine {
    private val model: Model
    private val recognizer: Recognizer

    init {
        val root = File(context.noBackupFilesDir, "wake-fa-0.42")
        val assetHash = context.assets.open("wake-fa/source-sha256").bufferedReader().use { it.readText().trim() }
        val marker = File(root, "source-sha256")
        if (!marker.isFile || marker.readText().trim() != assetHash) {
            root.deleteRecursively()
            fun copyAsset(path: String, dest: File) {
                val children = context.assets.list(path) ?: emptyArray()
                if (children.isEmpty()) {
                    dest.parentFile?.mkdirs()
                    context.assets.open(path).use { input -> dest.outputStream().use { input.copyTo(it) } }
                } else for (child in children) copyAsset("$path/$child", File(dest, child))
            }
            // Commit marker last: an interrupted extraction is retried next start.
            for (child in context.assets.list("wake-fa") ?: emptyArray()) {
                if (child != "source-sha256") copyAsset("wake-fa/$child", File(root, child))
            }
            marker.writeText(assetHash)
        }
        model = Model(root.absolutePath)
        try {
            val grammar = JSONArray(PersianWakePhrases.phrases + "[unk]").toString()
            recognizer = Recognizer(model, 16000f, grammar)
        } catch (error: Throwable) {
            model.close()
            throw error
        }
    }

    override fun accept(chunk: ShortArray): Boolean {
        val final = recognizer.acceptWaveForm(chunk, chunk.size)
        val json = JSONObject(if (final) recognizer.result else recognizer.partialResult)
        val text = json.optString(if (final) "text" else "partial")
        return PersianWakePhrases.matches(text)
    }

    override fun reset() = recognizer.reset()
    override fun close() {
        try { recognizer.close() } finally { model.close() }
    }
}
