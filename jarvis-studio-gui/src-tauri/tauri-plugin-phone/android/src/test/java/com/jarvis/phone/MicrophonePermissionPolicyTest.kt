package com.jarvis.phone

import org.junit.Assert.assertTrue
import org.junit.Test

class MicrophonePermissionPolicyTest {
    @Test fun grantedIsReportedAsGranted() {
        assertTrue(microphonePermissionSummary(true, false).contains("granted"))
    }

    @Test fun ordinaryDenialOffersRetry() {
        assertTrue(microphonePermissionSummary(false, false).contains("try again"))
    }

    @Test fun possibleBlockedOrDismissedPointsToSettingsWithoutClaimingCertainty() {
        val message = microphonePermissionSummary(false, true)
        assertTrue(message.contains("may be blocked"))
        assertTrue(message.contains("dismissed"))
        assertTrue(message.contains("settings"))
    }
}
