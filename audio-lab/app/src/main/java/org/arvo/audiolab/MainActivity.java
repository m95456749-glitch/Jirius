package org.arvo.audiolab;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Bundle;
import android.os.Debug;
import android.os.SystemClock;
import android.widget.*;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MainActivity extends Activity {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean recording = new AtomicBoolean(false);
    private final AtomicBoolean recordingBusy = new AtomicBoolean(false);
    private volatile boolean alive = true;
    private TextView status;
    private Spinner language;
    private byte[] pcm;
    private static final int SELECT_WAV = 7, MICROPHONE = 8;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL); layout.setPadding(20,20,20,20);
        TextView title = new TextView(this);
        title.setText("ARVO Audio Lab — incomplete scaffold\nNo STT or TTS model is installed. No network permission.");
        layout.addView(title);
        language = new Spinner(this);
        language.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, new String[]{"فارسی", "English", "Auto"}));
        layout.addView(language);
        addButton(layout,"Record (max 60 s)", () -> {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE);
            else startRecording();
        });
        addButton(layout,"Stop recording", () -> recording.set(false));
        addButton(layout,"Open PCM16 mono 16 kHz WAV", () -> {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("audio/*");
            startActivityForResult(i,SELECT_WAV);
        });
        addButton(layout,"Transcribe", () -> report("Unavailable: Whisper engine/model not integrated",0));
        addButton(layout,"Speak", () -> report("Unavailable: Ganji Adabi engine/model not integrated",0));
        status = new TextView(this); layout.addView(status); setContentView(layout);
    }
    private void addButton(LinearLayout root,String text,Runnable action) { Button b = new Button(this); b.setText(text); b.setOnClickListener(v -> action.run()); root.addView(b); }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request,permissions,grants);
        if(request == MICROPHONE && grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) startRecording();
        else if(request == MICROPHONE) report("Microphone permission denied",0);
    }
    private void startRecording() {
        if (!recordingBusy.compareAndSet(false,true)) { report("Already recording",0); return; }
        recording.set(true);
        worker.execute(() -> {
            long start = SystemClock.elapsedRealtime();
            AudioRecord record = null;
            try {
                int min = AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
                if (min <= 0) throw new IllegalStateException("16 kHz recording unavailable");
                record = new AudioRecord(MediaRecorder.AudioSource.MIC,16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,Math.max(min,4096));
                if (record.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("AudioRecord init failed");
                record.startRecording();
                ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buffer = new byte[4096];
                while(recording.get() && out.size() < 1_920_000) {
                    int read = record.read(buffer,0,Math.min(buffer.length,1_920_000-out.size()));
                    if (read < 0) throw new IllegalStateException("AudioRecord read error: " + read);
                    if (read > 0) out.write(buffer,0,read);
                }
                byte[] data = out.toByteArray();
                if (data.length == 0 || (data.length & 1) != 0) throw new IllegalStateException("No complete audio samples");
                runOnUiThread(() -> { pcm=data; report("Recorded " + data.length + " PCM bytes",SystemClock.elapsedRealtime()-start); });
            } catch(Exception e) { postError(e); }
            finally { recording.set(false); if(record != null) { try { record.stop(); } catch(IllegalStateException ignored) {} record.release(); } recordingBusy.set(false); }
        });
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request,result,data);
        if(request != SELECT_WAV || result != RESULT_OK || data == null || data.getData() == null) return;
        worker.execute(() -> {
            long start = SystemClock.elapsedRealtime();
            try (InputStream in = getContentResolver().openInputStream(data.getData())) {
                if(in == null) throw new IllegalStateException("Cannot open document");
                byte[] input = Wav.read(in);
                runOnUiThread(() -> { pcm=input; report("Imported " + input.length + " PCM bytes",SystemClock.elapsedRealtime()-start); });
            } catch(Exception e) { postError(e); }
        });
    }
    private void postError(Exception e) { runOnUiThread(() -> report("Error: " + e.getClass().getSimpleName() + ": " + e.getMessage(),0)); }
    private void report(String message,long elapsed) {
        if (!alive) return;
        Runtime r=Runtime.getRuntime(); long javaBytes=r.totalMemory()-r.freeMemory();
        status.setText(message + "\nElapsed ms: " + elapsed + "\nJava heap bytes: " + javaBytes + "\nNative allocated bytes: " + Debug.getNativeHeapAllocatedSize() + "\nLanguage: " + language.getSelectedItem());
    }
    @Override protected void onStop() { recording.set(false); super.onStop(); }
    @Override protected void onDestroy() { alive=false; recording.set(false); worker.shutdown(); pcm=null; super.onDestroy(); }
}
