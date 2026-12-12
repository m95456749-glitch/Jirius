package org.arvo.audiolab;

import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;

/** One request at a time. Cancel invalidates its result, not a running native decode. */
final class TranscriptionRunner {
    interface Work { String run() throws Exception; }
    interface Listener { void done(String text, Throwable error); }
    private final ExecutorService worker;
    private final Executor callback;
    private boolean busy, closed;
    private long generation;
    TranscriptionRunner(ExecutorService worker, Executor callback) { this.worker = worker; this.callback = callback; }
    synchronized boolean start(Work work, Listener listener) {
        if (closed || busy) return false;
        busy = true;
        long request = ++generation;
        try {
            worker.execute(() -> {
                String text = null; Throwable error = null;
                try { text = work.run(); } catch (Exception | LinkageError e) { error = e; }
                final String result = text; final Throwable failure = error;
                synchronized (this) { busy = false; if (closed || request != generation) return; }
                callback.execute(() -> {
                    synchronized (this) { if (closed || request != generation) return; }
                    listener.done(result, failure);
                });
            });
        } catch (RejectedExecutionException e) { busy = false; throw e; }
        return true;
    }
    synchronized void stop() { generation++; }
    synchronized void close() { closed = true; generation++; worker.shutdown(); }
}
