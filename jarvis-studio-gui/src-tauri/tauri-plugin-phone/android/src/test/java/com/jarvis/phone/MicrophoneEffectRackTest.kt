package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MicrophoneEffectRackTest {
    private class FakeEffect(val accepts: Boolean = true, val broken: Boolean = false, val badRelease: Boolean = false) : MicrophoneEffect {
        var enables = 0
        var releases = 0
        override fun enable(): Boolean {
            enables++
            if (broken) throw IllegalStateException("vendor enable failed")
            return accepts
        }
        override fun release() {
            releases++
            if (badRelease) throw IllegalStateException("vendor release failed")
        }
    }

    @Test fun allSupportedEffectsAreEnabledAndReleasedExactlyOnce() {
        val rack = MicrophoneEffectRack()
        val effects = List(3) { FakeEffect() }
        effects.forEachIndexed { index, effect -> rack.attach("effect$index") { effect } }
        assertTrue(effects.all { it.enables == 1 && it.releases == 0 })
        rack.release()
        rack.release()
        assertTrue(effects.all { it.releases == 1 })
    }

    @Test fun unavailableAgcDoesNotSkipNsOrAec() {
        val missing = mutableListOf<String>()
        val rack = MicrophoneEffectRack { missing.add(it) }
        val ns = FakeEffect()
        val aec = FakeEffect()
        rack.attach("AGC") { null }
        rack.attach("NS") { ns }
        rack.attach("AEC") { aec }
        assertEquals(listOf("AGC"), missing)
        assertEquals(1, ns.enables)
        assertEquals(1, aec.enables)
        rack.release()
    }

    @Test fun creationFailureDoesNotSkipOtherHardwareFilters() {
        val rack = MicrophoneEffectRack()
        val ns = FakeEffect()
        rack.attach("AGC") { throw SecurityException("vendor denied") }
        rack.attach("NS") { ns }
        assertEquals(1, ns.enables)
        rack.release()
    }

    @Test fun failedOrRefusedEnableReleasesTheCandidate() {
        val rack = MicrophoneEffectRack()
        val refused = FakeEffect(accepts = false)
        val broken = FakeEffect(broken = true)
        rack.attach("NS") { refused }
        rack.attach("AEC") { broken }
        rack.release()
        assertEquals(1, refused.releases)
        assertEquals(1, broken.releases)
    }

    @Test fun cleanupFailureDoesNotLeakTheRemainingFilters() {
        val rack = MicrophoneEffectRack()
        val broken = FakeEffect(badRelease = true)
        val healthy = FakeEffect()
        rack.attach("AGC") { broken }
        rack.attach("NS") { healthy }
        rack.release()
        assertEquals(1, healthy.releases)
    }
}
