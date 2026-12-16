package com.jarvis.phone
import android.content.Context
import java.io.File
object TtsFiles {
    fun shipped(context: Context) = true
    fun ensure(context: Context) = File(".")
}
