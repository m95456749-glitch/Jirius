package org.arvo.audiolab;

import org.junit.Test;
import static org.junit.Assert.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

public class TranscriptionRunnerTest {
    @Test public void reportsFarsiAndEnglishWithFakeBackend() throws Exception {
        for (Engines.Language language : new Engines.Language[]{Engines.Language.FA, Engines.Language.EN, Engines.Language.AUTO}) {
            ExecutorService worker = Executors.newSingleThreadExecutor();
            TranscriptionRunner runner = new TranscriptionRunner(worker, Runnable::run);
            CountDownLatch completed = new CountDownLatch(1);
            String[] output = new String[1];
            assertTrue(runner.start(() -> language == Engines.Language.FA ? "سلام" : "hello", (text, error) -> { assertNull(error); output[0]=text; completed.countDown(); }));
            assertTrue(completed.await(2, TimeUnit.SECONDS));
            assertEquals(language == Engines.Language.FA ? "سلام" : "hello", output[0]);
            runner.close();
        }
    }
    @Test public void stopDropsResultAndDoesNotFreeDuringWork() throws Exception {
        ExecutorService worker = Executors.newSingleThreadExecutor();
        TranscriptionRunner runner = new TranscriptionRunner(worker, Runnable::run);
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1), finished = new CountDownLatch(1);
        AtomicInteger callbacks = new AtomicInteger();
        assertTrue(runner.start(() -> { entered.countDown(); try { assertTrue(release.await(2, TimeUnit.SECONDS)); } finally { finished.countDown(); } return "ignored"; }, (a,b) -> callbacks.incrementAndGet()));
        assertTrue(entered.await(2, TimeUnit.SECONDS)); runner.stop();
        assertFalse(runner.start(() -> "must not overlap", (a,b) -> {}));
        release.countDown(); assertTrue(finished.await(2, TimeUnit.SECONDS));
        runner.close(); assertTrue(worker.awaitTermination(2, TimeUnit.SECONDS)); assertEquals(0,callbacks.get());
    }
    @Test public void requestsCanRunSequentially() throws Exception {
        ExecutorService worker = Executors.newSingleThreadExecutor();
        TranscriptionRunner runner = new TranscriptionRunner(worker,Runnable::run);
        for(int i=0;i<100;i++) {
            CountDownLatch done=new CountDownLatch(1);
            assertTrue(runner.start(() -> "fake", (text,error) -> done.countDown()));
            assertTrue(done.await(2,TimeUnit.SECONDS));
        }
        runner.close();
    }
}
