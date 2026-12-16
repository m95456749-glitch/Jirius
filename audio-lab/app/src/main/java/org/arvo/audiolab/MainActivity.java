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
    private final java.util.concurrent.atomic.AtomicReference<NativeWhisper> running = new java.util.concurrent.atomic.AtomicReference<>();
    private final TranscriptionRunner transcriber = new TranscriptionRunner(Executors.newSingleThreadExecutor(), this::runOnUiThread);
    private final java.util.ArrayDeque<String> history = new java.util.ArrayDeque<>();
    private Spinner language;
    private byte[] pcm;
    private static final int SELECT_WAV = 7, MICROPHONE = 8;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL); layout.setPadding(20,20,20,20);
        TextView title = new TextView(this);
        title.setText("ARVO Audio Lab — offline Whisper tiny\nNo network permission. TTS is not included.");
        layout.addView(title);
        language = new Spinner(this);
        language.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, new String[]{"فارسی", "English", "Auto"}));
        layout.addView(language);
        addButton(layout,"Record (max 30 s)", () -> {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE);
            else startRecording();
        });
        addButton(layout,"Stop recording", () -> recording.set(false));
        addButton(layout,"Open PCM16 mono 16 kHz WAV", () -> {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("audio/*");
            startActivityForResult(i,SELECT_WAV);
        });
        addButton(layout,"Transcribe", this::transcribe);
        addButton(layout,"Stop transcription", () -> { stopTranscription(); report("Cancellation requested; native resources release after the worker exits",0); });
        addButton(layout,"Speak", () -> report("Unavailable: Ganji Adabi engine/model not integrated",0));
        status = new TextView(this); layout.addView(status); ScrollView scroll = new ScrollView(this); scroll.addView(layout); setContentView(scroll);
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
                while(recording.get() && out.size() < 960_000) {
                    int read = record.read(buffer,0,Math.min(buffer.length,960_000-out.size()));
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
    private void transcribe() {
        if (pcm == null || pcm.length == 0) { report("Error: record or import audio first",0); return; }
        if (pcm.length > 960_000) { report("Error: Whisper input must be at most 30 seconds",0); return; }
        final byte[] input = pcm.clone();
        final Engines.Language selected = Engines.Language.values()[language.getSelectedItemPosition()];
        final long start = SystemClock.elapsedRealtime();
        NativeWhisper instance;
        try { instance = new NativeWhisper(); } catch (LinkageError e) { report("Native engine unavailable: " + e,0); return; }
        if (!running.compareAndSet(null, instance)) { report("A transcription is still running",0); return; }
        final String lang = selected == Engines.Language.FA ? "fa" : selected == Engines.Language.EN ? "en" : "auto";
        boolean accepted = transcriber.start(() -> {
            try { return instance.decode(getApplicationContext(), input, lang); }
            finally { running.compareAndSet(instance, null); }
        }, (text, error) -> {
            long ms = SystemClock.elapsedRealtime() - start;
            report(error == null ? "Language: " + selected + "\nTranscript: " + text : "Language: " + selected + "\nError: " + error, ms);
        });
        if (!accepted) running.compareAndSet(instance, null);
        report(accepted ? "Transcribing: " + selected : "A transcription is still running",0);
    }
    private void stopTranscription() { transcriber.stop(); NativeWhisper instance = running.get(); if (instance != null) instance.cancel(); }
    private void postError(Exception e) { runOnUiThread(() -> report("Error: " + e.getClass().getSimpleName() + ": " + e.getMessage(),0)); }
    private void report(String message,long elapsed) {
        if (!alive) return;
        Runtime r=Runtime.getRuntime(); long javaBytes=r.totalMemory()-r.freeMemory();
        String entry = message + "\nElapsed ms: " + elapsed + "\nJava heap bytes: " + javaBytes + "\nNative allocated bytes: " + Debug.getNativeHeapAllocatedSize() + "\nLanguage: " + language.getSelectedItem();
        history.addFirst(entry); while (history.size() > 20) history.removeLast();
        status.setText(android.text.TextUtils.join("\n---\n", history));
    }
    @Override protected void onStop() { recording.set(false); stopTranscription(); super.onStop(); }
    @Override protected void onDestroy() { alive=false; recording.set(false); stopTranscription(); transcriber.close(); worker.shutdown(); pcm=null; super.onDestroy(); }
}
