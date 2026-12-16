package org.arvo.voskprobe;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Bundle;
import android.os.Debug;
import android.os.SystemClock;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

/** Separate, foreground-only offline diagnostic. No transcript/audio is persisted. */
public final class MainActivity extends Activity {
    private static final int MICROPHONE = 17;
    private static final int RATE = 16000;
    private static final int MAX_BYTES = RATE * 2 * 10;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();
    private final AtomicBoolean recording = new AtomicBoolean();
    private volatile boolean alive = true;
    private volatile boolean discard = false;
    private TextView status;
    private String lastReport; // Only a user-requested save writes it to app-private storage.
    private Model model; // Worker thread owns and closes the model.
    private long loadMs;
    private int pssBeforeLoad, pssAfterLoad;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(20, 20, 20, 20);
        TextView title = new TextView(this);
        title.setText("Vosk offline probe · 16 kHz mono PCM16\n" +
                "No network permission. No audio is saved. Experimental only.");
        root.addView(title);
        Button load = new Button(this);
        load.setText("1. Verify and load local model");
        load.setOnClickListener(v -> loadModel());
        root.addView(load);
        Button record = new Button(this);
        record.setText("2. Record and transcribe (max 10 seconds)");
        record.setOnClickListener(v -> requestRecording());
        root.addView(record);
        Button stop = new Button(this);
        stop.setText("Stop recording");
        stop.setOnClickListener(v -> recording.set(false));
        root.addView(stop);
        Button save = new Button(this);
        save.setText("Save latest result locally");
        save.setOnClickListener(v -> saveReport());
        root.addView(save);
        status = new TextView(this);
        status.setTextIsSelectable(true);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(status);
        root.addView(scroll);
        setContentView(root);
        File external = getExternalFilesDir(null);
        show(external == null ? "App-specific storage unavailable" :
                "Place the verified mirror model in: " + new File(external, "model").getAbsolutePath());
    }

    private void loadModel() {
        if (!busy.compareAndSet(false, true)) { show("Another operation is running."); return; }
        discard = false;
        worker.execute(() -> {
            try {
                if (model != null) { post("Model already loaded. Load time: " + loadMs + " ms"); return; }
                File external = getExternalFilesDir(null);
                if (external == null) throw new IllegalStateException("App-specific storage unavailable");
                File dir = new File(external, "model");
                pssBeforeLoad = pssKiB();
                long start = SystemClock.elapsedRealtime();
                ModelVerifier.verify(dir);
                long verifiedMs = SystemClock.elapsedRealtime() - start;
                if (discard) return;
                start = SystemClock.elapsedRealtime();
                model = new Model(dir.getAbsolutePath());
                loadMs = SystemClock.elapsedRealtime() - start;
                pssAfterLoad = pssKiB();
                post("Mirror files verified (not proof of official provenance).\n" +
                        "Hash verification: " + verifiedMs + " ms\nModel load: " + loadMs + " ms\n" +
                        "PSS before/after load: " + pssBeforeLoad + " / " + pssAfterLoad + " KiB");
            } catch (Exception | LinkageError e) { post("Model error: " + e); }
            finally { busy.set(false); }
        });
    }

    private void requestRecording() {
        if (busy.get()) { show("Another operation is running."); return; }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE);
        } else startRecording();
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request != MICROPHONE) return;
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) startRecording();
        else show("Microphone permission denied.");
    }

    private void startRecording() {
        if (!busy.compareAndSet(false, true)) { show("Another operation is running."); return; }
        discard = false;
        recording.set(true);
        show("Recording. Press Stop or wait 10 seconds.");
        worker.execute(() -> {
            AudioRecord mic = null;
            try {
                if (model == null) throw new IllegalStateException("Verify and load model first");
                int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                if (min <= 0) throw new IllegalStateException("16 kHz mono PCM16 unavailable");
                mic = new AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT, Math.max(min, 4096));
                if (mic.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("AudioRecord initialization failed");
                mic.startRecording();
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] block = new byte[4096];
                while (recording.get() && !discard && output.size() < MAX_BYTES) {
                    int n = mic.read(block, 0, Math.min(block.length, MAX_BYTES - output.size()));
                    if (n < 0) throw new IllegalStateException("AudioRecord read error: " + n);
                    if (n > 0) output.write(block, 0, n);
                }
                mic.stop();
                mic.release();
                mic = null;
                byte[] pcm = output.toByteArray();
                if (discard) return;
                if (pcm.length == 0 || pcm.length % 2 != 0) throw new IllegalStateException("No complete audio samples");
                int pssBeforeDecode = pssKiB();
                long start = SystemClock.elapsedRealtime();
                StringBuilder text = new StringBuilder();
                int pssWithRecognizer, pssBeforeClose;
                try (Recognizer recognizer = new Recognizer(model, (float) RATE)) {
                    pssWithRecognizer = pssKiB();
                    for (int offset = 0; offset < pcm.length && !discard; offset += 8000) {
                        int count = Math.min(8000, pcm.length - offset);
                        byte[] chunk = java.util.Arrays.copyOfRange(pcm, offset, offset + count);
                        if (recognizer.acceptWaveForm(chunk, chunk.length))
                            appendText(text, recognizer.getResult());
                    }
                    if (!discard) appendText(text, recognizer.getFinalResult());
                    pssBeforeClose = pssKiB();
                }
                long elapsed = SystemClock.elapsedRealtime() - start;
                int pssAfterDecode = pssKiB();
                if (discard) return;
                postReport("Transcript: " + text + "\nAudio duration: " + (pcm.length * 1000L / (RATE * 2)) + " ms\n" +
                        "Model load: " + loadMs + " ms · Recognition: " + elapsed + " ms\n" +
                        "PSS KiB (snapshots, not peak):\nbefore/after load " + pssBeforeLoad + " / " + pssAfterLoad +
                        "\nbefore decode/recognizer/before close/after " + pssBeforeDecode + " / " + pssWithRecognizer + " / " + pssBeforeClose + " / " + pssAfterDecode);
            } catch (Exception | LinkageError e) { post("Recording or recognition error: " + e); }
            finally {
                recording.set(false);
                if (mic != null) {
                    try { mic.stop(); } catch (IllegalStateException ignored) { }
                    mic.release();
                }
                busy.set(false);
            }
        });
    }

    private static void appendText(StringBuilder output, String json) throws Exception {
        String segment = new JSONObject(json).optString("text", "").trim();
        if (!segment.isEmpty()) {
            if (output.length() > 0) output.append(' ');
            output.append(segment);
        }
    }

    private int pssKiB() {
        Debug.MemoryInfo info = new Debug.MemoryInfo();
        Debug.getMemoryInfo(info);
        return info.getTotalPss();
    }
    private void post(String text) { runOnUiThread(() -> { if (alive && !discard) show(text); }); }
    private void postReport(String text) {
        runOnUiThread(() -> { if (alive && !discard) { lastReport = text; show(text); } });
    }
    private void saveReport() {
        if (lastReport == null) { show("No completed result to save."); return; }
        try (java.io.FileOutputStream out = openFileOutput("latest-report.txt", MODE_PRIVATE)) {
            out.write(lastReport.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            show(lastReport + "\nSaved locally in app-private files/latest-report.txt");
        } catch (java.io.IOException e) { show("Could not save locally: " + e); }
    }
    private void show(String text) { if (status != null) status.setText(text); }

    @Override protected void onStop() {
        discard = true;
        recording.set(false);
        super.onStop();
    }
    @Override protected void onDestroy() {
        alive = false;
        discard = true;
        recording.set(false);
        worker.execute(() -> { if (model != null) { model.close(); model = null; } });
        worker.shutdown();
        super.onDestroy();
    }
}
