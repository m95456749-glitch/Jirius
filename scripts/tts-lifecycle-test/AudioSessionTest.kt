package com.jarvis.phone

private class FakeAudioBackend : SpeechAudioBackend {
    var requests = 0
    var registrations = 0
    var unregisters = 0
    var abandons = 0
    var grant = true
    var failRegistration = false
    var focusLoss: (() -> Unit)? = null
    var noisy: (() -> Unit)? = null
    override fun requestFocus(onLoss: () -> Unit): Boolean { requests++; focusLoss = onLoss; return grant }
    override fun registerNoisy(onNoisy: () -> Unit) {
        registrations++
        if (failRegistration) error("simulated registration failure")
        noisy = onNoisy
    }
    override fun unregisterNoisy() { unregisters++ }
    override fun abandonFocus() { abandons++ }
}

fun testAudioSession() {
    val fake = FakeAudioBackend()
    var interrupted = 0
    lateinit var session: SpeechAudioSession
    session = SpeechAudioSession(fake) { interrupted++; session.end() }
    check(session.begin())
    check(session.begin())
    check(fake.requests == 1 && fake.registrations == 1) { "replacement must reuse focus" }
    val oldCallback = fake.focusLoss!!
    fake.noisy!!()
    check(interrupted == 1 && fake.unregisters == 1 && fake.abandons == 1)
    check(session.begin())
    oldCallback()
    check(interrupted == 1) { "stale focus callback interrupted a later reply" }
    fake.focusLoss!!()
    check(interrupted == 2 && fake.abandons == 2)
    fake.grant = false
    check(!session.begin())
    check(fake.registrations == 2)
    fake.grant = true
    fake.failRegistration = true
    check(!session.begin())
    check(fake.abandons == 3) { "failed receiver registration leaked focus" }
    session.end()
    check(fake.abandons == 3) { "end must be idempotent" }
    println("PASS: focus loss, noisy-route interruption, denied focus, cleanup, and stale callbacks (test doubles)")
}
