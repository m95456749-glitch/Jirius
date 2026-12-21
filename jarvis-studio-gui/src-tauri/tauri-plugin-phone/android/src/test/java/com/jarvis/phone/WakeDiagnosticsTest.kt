package com.jarvis.phone

import org.junit.Assert.assertFalse
import org.junit.Test
import java.io.File

class WakeDiagnosticsTest {
    @Test fun forcedMicrophoneReleaseDiagnosticIsRemoved() {
        val root = File(System.getProperty("user.dir")).parentFile
        val source = File(root, "src/main/java/WakeWordService.kt").readText()
        assertFalse(source.contains("WakeDiagnostics"))
        assertFalse(source.contains("به اجبار میکروفن آزاد شد"))
    }
}
