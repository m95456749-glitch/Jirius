package com.jarvis.phone

import android.content.Context
import android.content.res.AssetManager
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/** Copies and verifies the bundled voice off the main thread before native model initialization. */
object TtsFiles {
    private const val ASSETS = "tts-fa"
    private val REQUIRED = listOf(
        "model.onnx", "tokens.txt", "espeak-ng-data/phondata", "espeak-ng-data/phonindex",
        "espeak-ng-data/phontab", "espeak-ng-data/intonations", "espeak-ng-data/fa_dict",
        "espeak-ng-data/en_dict", "espeak-ng-data/lang/ira/fa", "espeak-ng-data/lang/gmw/en",
    )

    fun shipped(context: Context): Boolean = try {
        context.assets.open("$ASSETS/VERSION").use { true }
    } catch (_: IOException) {
        false
    }

    /** Never accept a partial or modified copy just because its VERSION marker exists. */
    fun ensure(context: Context): File {
        val assets = context.assets
        val want = read(assets.open("$ASSETS/VERSION"))
        val dir = File(context.filesDir, ASSETS)
        val stamp = File(dir, "VERSION")
        if (stamp.isFile && want == read(stamp.inputStream()) && valid(assets, dir)) return dir

        // Do not expose a partial copy to a later startup if the disk fills or the process dies.
        val staging = File(context.filesDir, "$ASSETS.tmp")
        delete(staging)
        try {
            copy(assets, ASSETS, staging)
            if (!valid(assets, staging)) throw IOException("bundled voice copy failed integrity check")
            delete(dir)
            if (!staging.renameTo(dir)) throw IOException("could not install bundled voice files")
        } finally {
            delete(staging)
        }
        return dir
    }

    private fun valid(assets: AssetManager, dir: File): Boolean = try {
        REQUIRED.all { path ->
            val file = File(dir, path)
            file.isFile && file.length() > 0 &&
                digest(assets.open("$ASSETS/$path")).contentEquals(digest(file.inputStream()))
        }
    } catch (_: IOException) {
        false
    }

    private fun digest(input: InputStream): ByteArray = input.use {
        val hash = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(16 * 1024)
        while (true) {
            val count = it.read(buffer)
            if (count < 0) break
            if (count > 0) hash.update(buffer, 0, count)
        }
        hash.digest()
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
