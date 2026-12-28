package com.arvo.app

import android.app.Activity
import android.webkit.WebView
import android.view.View
import android.view.ViewGroup
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.ActivityTestRule
import org.junit.Rule
import org.junit.Test
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import com.jarvis.phone.WakeWordService

@RunWith(AndroidJUnit4::class)
class WakeIpcInstrumentation {
    @get:Rule val activityRule = ActivityTestRule(MainActivity::class.java)

    private fun findWebView(view: View): WebView? {
        if (view is WebView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) findWebView(view.getChildAt(i))?.let { return it }
        return null
    }

    private fun js(web: WebView, expression: String, timeoutSeconds: Long = 20): String {
        val latch = CountDownLatch(1)
        val answer = AtomicReference<String>()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { web.evaluateJavascript(expression) { value -> answer.set(value); latch.countDown() } }
        assertTrue("WebView evaluateJavascript callback timed out; JS=$expression", latch.await(timeoutSeconds, TimeUnit.SECONDS))
        val raw = answer.get() ?: "null"
        val decoded = try { org.json.JSONTokener(raw).nextValue() } catch (_: Throwable) { raw }
        return if (decoded is String) decoded else raw
    }

    private fun awaitHarness(web: WebView) {
        var ready = false
        for (attempt in 0 until 90) {
            val raw = js(web, "JSON.stringify({tauri:!!window.__TAURI_INTERNALS__, harness:!!window.__WAKE_IPC_HARNESS__})", 3)
            val value = JSONObject(raw)
            if (value.optBoolean("tauri") && value.optBoolean("harness")) { ready = true; break }
            Thread.sleep(1000)
        }
        assertTrue("App WebView did not load Tauri + injected CI harness", ready)
    }

    private fun wav(size: Int): ByteArray {
        require(size >= 44 && (size - 44) % 2 == 0)
        val b = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray(Charsets.US_ASCII)); b.putInt(size - 8)
        b.put("WAVEfmt ".toByteArray(Charsets.US_ASCII)); b.putInt(16); b.putShort(1); b.putShort(1)
        b.putInt(16000); b.putInt(32000); b.putShort(2); b.putShort(16)
        b.put("data".toByteArray(Charsets.US_ASCII)); b.putInt(size - 44)
        while (b.hasRemaining()) b.put(0)
        return b.array()
    }

    private fun seed(seq: Int, bytes: ByteArray) {
        val type = WakeWordService::class.java
        val companionField = type.getDeclaredField("Companion").apply { isAccessible = true }
        val companion = companionField.get(null)
        fun field(name: String): java.lang.reflect.Field = sequenceOf(companion.javaClass, type)
            .mapNotNull { c -> try { c.getDeclaredField(name).apply { isAccessible = true } } catch (_: NoSuchFieldException) { null } }
            .firstOrNull() ?: error("Missing baseline WakeWordService state field: $name")
        val seqAtomic = field("wakeSeq").get(if (field("wakeSeq").declaringClass == type) null else companion) as java.util.concurrent.atomic.AtomicInteger
        seqAtomic.set(seq)
        val pending = field("pendingWakeSeq").get(if (field("pendingWakeSeq").declaringClass == type) null else companion) as java.util.concurrent.atomic.AtomicInteger
        pending.set(seq)
        val preRollClass = Class.forName("com.jarvis.phone.WakeWordService\$PreRoll")
        val encoded = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
        val ctor = preRollClass.getDeclaredConstructor(Int::class.javaPrimitiveType, String::class.java, Boolean::class.javaPrimitiveType).apply { isAccessible = true }
        field("lastPreRoll").set(if (field("lastPreRoll").declaringClass == type) null else companion, ctor.newInstance(seq, encoded, true))
    }

    private fun jsAwait(web: WebView, source: String, label: String): JSONObject {
        val key = "__WAKE_IPC_RESULT__"
        js(web, "window.$key=null;(async()=>{try{window.$key={ok:true,value:await ($source)}}catch(e){window.$key={ok:false,error:String(e),stack:e?.stack||''}}})()")
        var result: JSONObject? = null
        for (attempt in 0 until 120) {
            val raw = js(web, "JSON.stringify(window.$key)", 3)
            if (raw != "null") { result = JSONObject(raw); break }
            Thread.sleep(250)
        }
        assertNotNull("$label: JavaScript invoke Promise never settled", result)
        val answer = result!!
        assertTrue("$label rejected/raised in real WebView: ${answer.optString("error")}\n${answer.optString("stack")}", answer.optBoolean("ok"))
        return answer.getJSONObject("value")
    }

    private fun directFixture(web: WebView, seq: Int, size: Int) {
        val bytes = wav(size)
        val expectedSha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        seed(seq, bytes)
        val response = jsAwait(web, "(async()=>{const {invoke}=await import('@tauri-apps/api/core');const r=await invoke('plugin:phone|poll_wake_word');if(!r||r.seq!==$seq)throw Error('seq mismatch: '+JSON.stringify(r));if(typeof r.preRoll!=='string')throw Error('preRoll missing or not a flat string: '+JSON.stringify(r));if(r.wavBase64!==undefined)throw Error('unexpected nested/alternate clip shape');const raw=atob(r.preRoll);const u=Uint8Array.from(raw,c=>c.charCodeAt(0));if(u.byteLength!==$size)throw Error('decoded length '+u.byteLength);const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',u))).map(x=>x.toString(16).padStart(2,'0')).join('');if(hash!=='$expectedSha')throw Error('decoded SHA-256 '+hash);const blob=new Blob([u],{type:'audio/wav'});const again=new Uint8Array(await blob.arrayBuffer());const bh=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',again))).map(x=>x.toString(16).padStart(2,'0')).join('');if(blob.size!==$size||bh!=='$expectedSha')throw Error('Blob mismatch size='+blob.size+' sha='+bh);const next=await invoke('plugin:phone|poll_wake_word');if(next.seq!==$seq||next.preRoll!==undefined)throw Error('one-shot second poll mismatch: '+JSON.stringify(next));return {seq:r.seq,shape:Object.keys(r).sort(),base64Chars:r.preRoll.length,decodedBytes:u.byteLength,sha256:hash,blobBytes:blob.size,arrayBufferSha256:bh,secondPollHasClip:Object.prototype.hasOwnProperty.call(next,'preRoll'),secondPollPending:next.pending}})()", "fixture seq=$seq size=$size")
        assertEquals(seq, response.getInt("seq"))
        assertEquals(((size + 2) / 3) * 4, response.getInt("base64Chars"))
        assertEquals(size, response.getInt("decodedBytes")); assertEquals(size, response.getInt("blobBytes"))
        assertEquals(expectedSha, response.getString("sha256")); assertEquals(expectedSha, response.getString("arrayBufferSha256"))
        assertFalse("One-shot clip returned twice", response.getBoolean("secondPollHasClip"))
        assertFalse("One-shot pending flag remained after consumption", response.getBoolean("secondPollPending"))
        android.util.Log.i("WakeIpc", "DIRECT_PASS seq=$seq bytes=$size b64=${size * 4 / 3} sha256=$expectedSha secondPollNoClip=true")
    }

    @Test fun realWebViewTauriPollAndWakeListenerHandoff() {
        val activity: Activity = activityRule.activity
        val web = findWebView(activity.window.decorView) ?: fail("No live Android WebView in MainActivity")
        awaitHarness(web)
        directFixture(web, 73001, 1024)
        directFixture(web, 73002, 295724)

        val bytes = wav(295724)
        val expectedSha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        seed(73003, bytes)
        js(web, "window.__WAKE_IPC_HARNESS__.startListener()")
        var snapshot: JSONObject? = null
        repeat(100) {
            val raw = js(web, "JSON.stringify(window.__WAKE_IPC_HARNESS__.snapshot())", 3)
            snapshot = JSONObject(raw)
            if (snapshot!!.optInt("sttCount") >= 1 && snapshot!!.optJSONArray("commands")?.length() ?: 0 >= 1) return@repeat
            Thread.sleep(250)
        }
        val final = JSONObject(js(web, "JSON.stringify(window.__WAKE_IPC_HARNESS__.snapshot())", 3))
        assertEquals("STT must receive the one device-sized Blob exactly once", 1, final.getInt("sttCount"))
        assertEquals(295724, final.getJSONArray("sttSizes").getInt(0))
        assertEquals(expectedSha, final.getJSONArray("sttSha256").getString(0))
        assertEquals("Hey Nex open settings", final.getJSONArray("commands").getString(0))
        Thread.sleep(1800)
        val settled = JSONObject(js(web, "JSON.stringify(window.__WAKE_IPC_HARNESS__.snapshot())", 3))
        assertEquals("Duplicate STT", 1, settled.getInt("sttCount")); assertEquals("Duplicate command", 1, settled.getJSONArray("commands").length())
        assertEquals("Listener handling/finally did not clear", false, settled.getBoolean("handling"))
        val calls = settled.getJSONArray("calls")
        var pollCount = 0; var startCount = 0
        for (i in 0 until calls.length()) when (calls.getJSONObject(i).getString("cmd")) {
            "plugin:phone|poll_wake_word" -> pollCount++
            "plugin:phone|start_wake_word" -> startCount++
        }
        assertTrue("Real native polling invoke was not observed", pollCount >= 1)
        assertTrue("Native rearm start_wake_word was not requested; calls=$calls", startCount >= 2)
        assertEquals(expectedSha, MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) })
        android.util.Log.i("WakeIpc", "WEBVIEW_HANDOFF_PASS seq=73003 bytes=295724 sha256=$expectedSha stt=1 command=1 polls=$pollCount nativeRearmRequests=$startCount handling=false")
        js(web, "window.__WAKE_IPC_HARNESS__.stop()")
    }
}
