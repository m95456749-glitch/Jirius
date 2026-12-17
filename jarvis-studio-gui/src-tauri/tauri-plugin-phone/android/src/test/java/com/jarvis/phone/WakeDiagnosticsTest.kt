package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class WakeDiagnosticsTest {
    @Test fun stageLabelsMatchTheFieldTestProtocol() {
        assertEquals("[NEX: WAKE]", WakeDiagnostics.WAKE_LABEL)
        assertEquals("[NEX: JANAM_DONE]", WakeDiagnostics.JANAM_DONE_LABEL)
        assertEquals("[NEX: ACT_REQ]", WakeDiagnostics.ACT_REQ_LABEL)
        assertEquals("[NEX: SVC_REQ]", WakeDiagnostics.SVC_REQ_LABEL)
        assertEquals("[NEX: HEARD]", WakeDiagnostics.HEARD_LABEL)
        assertEquals("[NEX: MIC_OPEN]", WakeDiagnostics.MIC_OPEN_LABEL)
        assertEquals("[NEX: LISTENING]", WakeDiagnostics.LISTENING_LABEL)
        assertEquals("[NEX: ERR_7]", WakeDiagnostics.errorLabel(7))
        assertEquals("[NEX: ERR_3]", WakeDiagnostics.errorLabel(3))
        assertEquals("[NEX: ERR_FOCUS]", WakeDiagnostics.errorLabel("FOCUS"))
        assertEquals("[NEX: ERR_PERMISSION]", WakeDiagnostics.errorLabel("PERMISSION"))
    }
}
