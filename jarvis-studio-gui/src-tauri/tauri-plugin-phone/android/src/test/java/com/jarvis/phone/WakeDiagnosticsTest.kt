package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class WakeDiagnosticsTest {
    @Test fun onlyEmergencyWatchdogToastRemains() {
        assertEquals("[NEX - ⚠️] نجات اضطراری: میکروفون به اجبار آزاد شد", WakeDiagnostics.WATCHDOG_LABEL)
    }
}
