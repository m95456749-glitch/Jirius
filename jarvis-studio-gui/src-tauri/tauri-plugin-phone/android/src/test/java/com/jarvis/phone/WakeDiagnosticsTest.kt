package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class WakeDiagnosticsTest {
    @Test fun stageLabelsMatchTheFieldTestProtocol() {
        assertEquals("[NEX - ۱] 🟢 بیدارباش: کلمه نکس شنیده شد", WakeDiagnostics.WAKE_LABEL)
        assertEquals("[NEX: JANAM_DONE]", WakeDiagnostics.JANAM_DONE_LABEL)
        assertEquals("[NEX - ۲] 🎙️ در حال شنیدن صحبت شما...", WakeDiagnostics.MIC_OPEN_LABEL)
        assertEquals("[NEX - ۳] ⚙️ پایان گفتار / آزادسازی میکروفون", WakeDiagnostics.STT_TEARDOWN_LABEL)
        assertEquals("[NEX - ۴] 🔊 بررسی سلامت خط صدا", WakeDiagnostics.REARM_HEALTH_LABEL)
        assertEquals("[NEX - ۵] ✅ آماده‌باش کامل: بگو نکس!", WakeDiagnostics.WAKE_ARMED_LABEL)
        assertEquals("[NEX - ⚠️] نجات اضطراری: میکروفون به اجبار آزاد شد", WakeDiagnostics.WATCHDOG_LABEL)
        assertEquals("[NEX: ERR_7]", WakeDiagnostics.errorLabel(7))
        assertEquals("[NEX: ERR_3]", WakeDiagnostics.errorLabel(3))
        assertEquals("[NEX: ERR_FOCUS]", WakeDiagnostics.errorLabel("FOCUS"))
        assertEquals("[NEX: ERR_PERMISSION]", WakeDiagnostics.errorLabel("PERMISSION"))
    }
}
