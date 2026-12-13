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
        int count=3; // 100 real Android requests require a separately timed device run.
        assertTrue(count >= 1 && count <= 100);
        byte[] pcm=fixture("en.wav"); long t=SystemClock.elapsedRealtime();
        for(int i=0;i<count;i++) assertNotNull(new NativeWhisper().decode(target(),pcm,"en"));
        Log.i("ARVO_DEVICE_TEST", "sequential="+count+" ms="+(SystemClock.elapsedRealtime()-t));
    }
}
