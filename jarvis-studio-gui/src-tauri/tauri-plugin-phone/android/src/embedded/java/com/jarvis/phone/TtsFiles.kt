package com.jarvis.phone

import android.content.Context
import android.content.res.AssetManager
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.charset.StandardCharsets

/**
 * The built-in Persian voice ships in the APK's assets (`assets/tts-fa`: model, tokens,
 * espeak-ng-data, VERSION). sherpa-onnx reads *files*, so on first use they are copied into the
 * app's own storage — once per voice version, marked by VERSION, so an app update carrying a new
 * voice copies again and an unchanged one never does.
 *
 * Only compiled when the voice was fetched (see `scripts/fetch-tts-fa.mjs`).
 */
object TtsFiles {
    private const val ASSETS = "tts-fa"

    /** True when this APK carries the voice at all. */
    fun shipped(context: Context): Boolean = try {
        context.assets.open("$ASSETS/VERSION").use { true }
    } catch (_: IOException) {
        false
    }

    /** The voice's directory in the app's storage, copied from the assets if missing or out of date. */
    fun ensure(context: Context): File {
        val assets = context.assets
        val want = read(assets.open("$ASSETS/VERSION"))
        val dir = File(context.filesDir, ASSETS)
        val stamp = File(dir, "VERSION")
        if (stamp.isFile && want == read(stamp.inputStream())) return dir
        delete(dir)
        copy(assets, ASSETS, dir)
        return dir
    }

    private fun copy(assets: AssetManager, path: String, to: File) {
        val kids = assets.list(path)
        if (kids.isNullOrEmpty()) {
            to.parentFile?.mkdirs()
            assets.open(path).use { input -> FileOutputStream(to).use { output -> input.copyTo(output) } }
            return
        }
        to.mkdirs()
        for (kid in kids) copy(assets, "$path/$kid", File(to, kid))
    }

    private fun read(input: InputStream): String =
        input.use { it.readBytes().toString(StandardCharsets.UTF_8).trim() }

    private fun delete(file: File) {
        file.listFiles()?.forEach { delete(it) }
        file.delete()
    }
}
