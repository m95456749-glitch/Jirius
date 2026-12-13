package org.arvo.audiolab;

import android.content.Context;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.CancellationException;

/** One request per instance. cancel never frees native memory concurrently with decode. */
final class NativeWhisper {
    private static final String HASH = "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7";
    private static final Object MODEL_LOCK = new Object();
    private final Object lock = new Object();
    private boolean cancelled;
    private long pointer;
    private long lastAbortHits;
    static { System.loadLibrary("arvo_whisper"); }
    private static native long create(String path);
    private static native byte[] run(long pointer, byte[] pcm, String language);
    private static native void cancelNative(long pointer);
    private static native void release(long pointer);
    private static native long abortChecks(long pointer);
    private static native long abortHits(long pointer);
    long abortChecksForTest() { synchronized(lock) { return pointer == 0 ? 0 : abortChecks(pointer); } }
    long abortHitsForTest() { synchronized(lock) { return pointer == 0 ? lastAbortHits : abortHits(pointer); } }

    String decode(Context context, byte[] pcm, String language) throws Exception {
        File model = prepareModel(context);
        synchronized (lock) { if (cancelled) throw new CancellationException(); }
        // Model loading cannot be interrupted. Never hold the UI-visible lock while loading.
        long created = create(model.getAbsolutePath());
        synchronized (lock) {
            if (cancelled) { release(created); throw new CancellationException(); }
            pointer = created;
        }
        try {
            synchronized (lock) { if (cancelled) throw new CancellationException(); }
            return new String(run(pointer, pcm, language), StandardCharsets.UTF_8);
        } finally {
            synchronized (lock) { if(pointer != 0) { lastAbortHits=abortHits(pointer); release(pointer); pointer=0; } }
        }
    }
    void cancel() {
        synchronized (lock) { cancelled=true; if(pointer != 0) cancelNative(pointer); }
    }
    private static File prepareModel(Context context) throws Exception {
        synchronized (MODEL_LOCK) {
            File dir = new File(context.getFilesDir(), "models");
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("Cannot create model directory");
            File out = new File(dir, "ggml-tiny-q5_1.bin");
            if (out.isFile() && HASH.equals(hash(out))) return out;
            File temp = File.createTempFile("whisper-", ".tmp", dir);
            try {
                try (InputStream in=context.getAssets().open("models/ggml-tiny-q5_1.bin"); OutputStream file=new FileOutputStream(temp)) {
                    byte[] buf=new byte[65536]; int n;
                    while ((n=in.read(buf))!=-1) file.write(buf,0,n);
                }
                if (!HASH.equals(hash(temp))) throw new IOException("Whisper model SHA-256 mismatch");
                if (out.exists() && !out.delete()) throw new IOException("Cannot replace invalid model");
                if (!temp.renameTo(out)) throw new IOException("Cannot install verified model");
                return out;
            } finally { if(temp.exists()) temp.delete(); }
        }
    }
    private static String hash(File file) throws Exception {
        MessageDigest d=MessageDigest.getInstance("SHA-256");
        try (InputStream in=new FileInputStream(file)) { byte[] buf=new byte[65536]; int n; while((n=in.read(buf))!=-1) d.update(buf,0,n); }
        StringBuilder s=new StringBuilder(64); for(byte b : d.digest()) s.append(String.format(java.util.Locale.ROOT,"%02x",b & 255)); return s.toString();
    }
}
