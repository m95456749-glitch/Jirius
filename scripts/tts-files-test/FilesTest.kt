package com.jarvis.phone
import android.content.Context
import android.content.res.AssetManager
import java.io.File
import java.nio.file.Files

fun main() {
    val root = Files.createTempDirectory("arvo-voice-files-").toFile()
    try {
        val assets = File(root, "assets/tts-fa")
        val names = listOf("VERSION", "model.onnx", "tokens.txt", "espeak-ng-data/phondata", "espeak-ng-data/phonindex",
            "espeak-ng-data/phontab", "espeak-ng-data/intonations", "espeak-ng-data/fa_dict", "espeak-ng-data/en_dict",
            "espeak-ng-data/lang/ira/fa", "espeak-ng-data/lang/gmw/en")
        for (name in names) {
            val file = File(assets, name)
            file.parentFile?.mkdirs()
            file.writeText("original-$name")
        }
        val ctx = Context(AssetManager(File(root, "assets")), File(root, "files").apply { mkdirs() })
        check(TtsFiles.shipped(ctx))
        val installed = TtsFiles.ensure(ctx)
        check(File(installed, "model.onnx").readText() == "original-model.onnx")
        File(installed, "model.onnx").writeText("corrupt-but-not-empty")
        TtsFiles.ensure(ctx)
        check(File(installed, "model.onnx").readText() == "original-model.onnx") { "corrupt copy was not repaired" }
        File(installed, "tokens.txt").delete()
        TtsFiles.ensure(ctx)
        check(File(installed, "tokens.txt").readText() == "original-tokens.txt") { "missing copy was not repaired" }
        File(assets, "espeak-ng-data/fa_dict").delete()
        File(installed, "tokens.txt").delete()
        var failed = false
        try { TtsFiles.ensure(ctx) } catch (_: Exception) { failed = true }
        check(failed) { "missing asset must fail rather than use partial files" }
        check(!File(ctx.filesDir, "tts-fa.tmp").exists()) { "partial staging copy not cleaned" }
        println("PASS: staged copy, corrupted and missing files, integrity checks, and staging cleanup")
    } finally {
        root.deleteRecursively()
    }
}
