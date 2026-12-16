package org.arvo.audiolab;

import android.content.Context;
import android.os.Debug;
import android.os.SystemClock;
import android.test.InstrumentationTestCase;
import android.util.Log;
import java.io.InputStream;
import java.util.concurrent.*;

/** Real Android/JNI tests, separate from JVM fakes. The fixture audio is not packaged into the app. */
public final class NativeWhisperDeviceTest extends InstrumentationTestCase {
    private Context target() { return getInstrumentation().getTargetContext(); }
    private byte[] fixture(String name) throws Exception {
        try(InputStream in=getInstrumentation().getContext().getAssets().open(name)) { return Wav.read(in); }
    }
    private void assertReleased(NativeWhisper engine) throws Exception {
        java.lang.reflect.Field ptr=NativeWhisper.class.getDeclaredField("pointer");
        ptr.setAccessible(true);
        assertEquals("Native handle retained after request",0L,ptr.getLong(engine));
    }
    private void decode(String file,String language) throws Exception {
        byte[] pcm=fixture(file); long started=SystemClock.elapsedRealtime();
        Debug.MemoryInfo before=new Debug.MemoryInfo(); Debug.getMemoryInfo(before);
        String text=new NativeWhisper().decode(target(),pcm,language);
        Debug.MemoryInfo after=new Debug.MemoryInfo(); Debug.getMemoryInfo(after);
        Log.i("ARVO_DEVICE_TEST", "case="+file+" language="+language+" ms="+(SystemClock.elapsedRealtime()-started)+" pss_before_kib="+before.getTotalPss()+" pss_after_kib="+after.getTotalPss()+" text="+text);
        assertNotNull(text); assertFalse("Empty transcript", text.trim().isEmpty());
    }
    public void test01Persian() throws Exception { decode("fa.wav","fa"); }
    public void test02English() throws Exception { decode("en.wav","en"); }
    public void test03AutoPersian() throws Exception { decode("fa.wav","auto"); }
    public void test04AutoEnglish() throws Exception { decode("en.wav","auto"); }
    public void test05CancelledBeforeDecode() throws Exception {
        NativeWhisper engine=new NativeWhisper(); engine.cancel();
        try { engine.decode(target(),fixture("en.wav"),"en"); fail("Expected cancellation"); }
        catch(CancellationException expected) { Log.i("ARVO_DEVICE_TEST","pre_cancel=passed"); }
    }
    public void test07MissingModelIsReported() throws Exception {
        java.lang.reflect.Method create=NativeWhisper.class.getDeclaredMethod("create",String.class);
        create.setAccessible(true);
        java.io.File missing=new java.io.File(target().getFilesDir(),"nonexistent-native-test-model.bin");
        assertFalse(missing.exists());
        try { create.invoke(null, missing.getAbsolutePath()); fail("Expected native model load failure"); }
        catch(java.lang.reflect.InvocationTargetException e) { assertTrue(e.getCause() instanceof IllegalStateException); }
        Log.i("ARVO_DEVICE_TEST", "missing_model=reported");
    }
    public void test06Sequential() throws Exception {
        final int count=100;
        byte[] pcm=java.util.Arrays.copyOf(fixture("en.wav"),32000); // First second; 100 real end-to-end requests.
        long t=SystemClock.elapsedRealtime();
        Debug.MemoryInfo initial=new Debug.MemoryInfo(); Debug.getMemoryInfo(initial);
        for(int i=0;i<count;i++) {
            long start=SystemClock.elapsedRealtime();
            NativeWhisper request=new NativeWhisper();
            assertNotNull(request.decode(target(),pcm,"en"));
            assertReleased(request);
            Debug.MemoryInfo now=new Debug.MemoryInfo(); Debug.getMemoryInfo(now);
            Log.i("ARVO_DEVICE_TEST", "sequential_completed="+(i+1)+" ms="+(SystemClock.elapsedRealtime()-start)+" pss_kib="+now.getTotalPss());
        }
        Debug.MemoryInfo after=new Debug.MemoryInfo(); Debug.getMemoryInfo(after);
        Log.i("ARVO_DEVICE_TEST", "sequential="+count+" ms="+(SystemClock.elapsedRealtime()-t)+" pss_before_kib="+initial.getTotalPss()+" pss_after_kib="+after.getTotalPss());
    }
    public void test08CancelDuringNativeDecode() throws Exception {
        final NativeWhisper engine=new NativeWhisper(); final byte[] pcm=fixture("en.wav");
        final java.util.concurrent.atomic.AtomicReference<Throwable> failure=new java.util.concurrent.atomic.AtomicReference<>();
        Thread worker=new Thread(() -> { try { engine.decode(target(),pcm,"en"); failure.set(new AssertionError("Decode finished before cancellation")); } catch(Throwable t) { failure.set(t); } });
        worker.start();
        long deadline=SystemClock.elapsedRealtime()+120000;
        while(worker.isAlive() && engine.abortChecksForTest()==0 && SystemClock.elapsedRealtime()<deadline) Thread.sleep(10);
        long checks=engine.abortChecksForTest(); long start=SystemClock.elapsedRealtime();
        engine.cancel(); worker.join(120000);
        long elapsed=SystemClock.elapsedRealtime()-start;
        assertFalse("Worker did not exit after cancellation",worker.isAlive());
        assertTrue("Never reached native decoder callback",checks>0);
        assertTrue("Expected CancellationException, got "+failure.get(),failure.get() instanceof CancellationException);
        assertTrue("Native callback did not observe cancellation",engine.abortHitsForTest()>0);
        assertReleased(engine);
        // Cancellation is per-request; a fresh engine must still perform JNI inference.
        NativeWhisper next=new NativeWhisper();
        long retryStart=SystemClock.elapsedRealtime();
        assertNotNull(next.decode(target(),java.util.Arrays.copyOf(pcm,32000),"en"));
        assertReleased(next);
        Log.i("ARVO_DEVICE_TEST", "cancel_latency_ms="+elapsed+" checks_before="+checks+" callback_hits="+engine.abortHitsForTest()+" post_cancel_new_request_ms="+(SystemClock.elapsedRealtime()-retryStart)+" post_cancel_release=passed");
    }
    public void test09InstalledModelAndNativeInitialization() throws Exception {
        java.lang.reflect.Method prepare=NativeWhisper.class.getDeclaredMethod("prepareModel",Context.class);
        java.lang.reflect.Method create=NativeWhisper.class.getDeclaredMethod("create",String.class);
        java.lang.reflect.Method release=NativeWhisper.class.getDeclaredMethod("release",long.class);
        prepare.setAccessible(true); create.setAccessible(true); release.setAccessible(true);
        long t=SystemClock.elapsedRealtime();
        java.io.File model=(java.io.File)prepare.invoke(null,target());
        long copyMs=SystemClock.elapsedRealtime()-t;
        java.security.MessageDigest sha=java.security.MessageDigest.getInstance("SHA-256");
        try(InputStream in=new java.io.FileInputStream(model)) { byte[] buf=new byte[65536]; int n; while((n=in.read(buf))!=-1) sha.update(buf,0,n); }
        StringBuilder actual=new StringBuilder(); for(byte b:sha.digest()) actual.append(String.format(java.util.Locale.ROOT,"%02x",b & 255));
        assertEquals("818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",actual.toString());
        t=SystemClock.elapsedRealtime(); long handle=(Long)create.invoke(null,model.getAbsolutePath());
        long loadMs=SystemClock.elapsedRealtime()-t; assertTrue(handle!=0);
        release.invoke(null,handle);
        String maps; try(InputStream in=new java.io.FileInputStream("/proc/self/maps")) { java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream(); byte[] buf=new byte[8192]; int n; while((n=in.read(buf))!=-1) out.write(buf,0,n); maps=out.toString("UTF-8"); }
        // With extractNativeLibs=false, Android can map the ELF from base.apk,
        // so /proc/self/maps need not contain the library entry's filename.
        String apk=target().getApplicationInfo().sourceDir;
        java.util.zip.ZipFile zip=new java.util.zip.ZipFile(apk);
        // An ARM64-only APK can run under native-bridge translation on an x86
        // system image. Report the packaged ABI separately from the system ABI.
        String abi=zip.getEntry("lib/arm64-v8a/libarvo_whisper.so")!=null ? "arm64-v8a" : "x86_64";
        java.util.zip.ZipEntry entry=zip.getEntry("lib/"+abi+"/libarvo_whisper.so");
        assertNotNull("JNI library is absent from installed APK",entry);
        long nativeBytes=entry.getSize(); zip.close();
        Log.i("ARVO_DEVICE_TEST", "model_copy_verify_ms="+copyMs+" native_model_load_ms="+loadMs+" model_bytes="+model.length()+" model_sha256="+actual+" apk="+apk+" packaged_abi="+abi+" system_abi="+android.os.Build.SUPPORTED_ABIS[0]+" native_bytes="+nativeBytes+" maps_named_library="+maps.contains("libarvo_whisper.so"));
    }

}
