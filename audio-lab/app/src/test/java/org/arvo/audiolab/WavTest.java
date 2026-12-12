package org.arvo.audiolab;
import org.junit.Test;
import static org.junit.Assert.*;
import java.io.ByteArrayInputStream;
import java.io.IOException;
public class WavTest {
    @Test public void roundTrip100() throws Exception {
        for (int i=0;i<100;i++) {
            byte[] pcm = new byte[]{(byte)i, 0, 2, 3};
            assertArrayEquals(pcm, Wav.read(new ByteArrayInputStream(Wav.encode(pcm))));
        }
    }
    @Test public void rejectsEmptyInputAndEmptyPcm() throws Exception {
        try { Wav.read(new ByteArrayInputStream(new byte[0])); fail(); } catch (IOException expected) { }
        try { Wav.encode(new byte[0]); fail(); } catch (IllegalArgumentException expected) { }
    }
    @Test public void rejectsTruncationAndWrongFormat() throws Exception {
        byte[] b = Wav.encode(new byte[]{0, 1});
        b[24] = 0;
        try { Wav.read(new ByteArrayInputStream(b)); fail(); } catch (IOException expected) { }
        try { Wav.read(new ByteArrayInputStream(new byte[]{1,2})); fail(); } catch (IOException expected) { }
    }
}
