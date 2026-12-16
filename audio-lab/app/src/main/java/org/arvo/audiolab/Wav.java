package org.arvo.audiolab;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/** Strict 16 kHz mono PCM16 input, with bounded memory and RIFF chunk validation. */
final class Wav {
    static final int MAX_BYTES = 16_000 * 2 * 60 + 65536;
    static byte[] read(InputStream stream) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] block = new byte[8192];
        int n;
        while ((n = stream.read(block)) != -1) {
            if (out.size() + n > MAX_BYTES) throw new IOException("WAV exceeds 60 second limit");
            out.write(block, 0, n);
        }
        byte[] b = out.toByteArray();
        if (b.length < 12 || !tag(b, 0, "RIFF") || !tag(b, 8, "WAVE")) throw new IOException("Not RIFF/WAVE");
        long end = 8L + u32(b, 4);
        if (end != b.length) throw new IOException("Invalid RIFF size");
        boolean format = false;
        byte[] pcm = null;
        int p = 12;
        while (p < end) {
            if (p + 8 > end) throw new IOException("Truncated chunk");
            long size = u32(b, p + 4);
            long next = (long)p + 8 + size + (size & 1);
            if (next > end) throw new IOException("Truncated chunk data");
            if (tag(b, p, "fmt ")) {
                if (format || size < 16 || u16(b,p+8)!=1 || u16(b,p+10)!=1 || u32(b,p+12)!=16000 || u32(b,p+16)!=32000 || u16(b,p+20)!=2 || u16(b,p+22)!=16) throw new IOException("WAV must be PCM16, mono, 16 kHz");
                format = true;
            } else if (tag(b,p,"data")) {
                if (pcm != null || size == 0 || (size & 1) != 0 || size > 1_920_000) throw new IOException("Invalid PCM data");
                pcm = java.util.Arrays.copyOfRange(b,p+8,p+8+(int)size);
            }
            p = (int)next;
        }
        if (!format || pcm == null) throw new IOException("Missing format or data");
        return pcm;
    }
    static byte[] encode(byte[] pcm) {
        if (pcm.length == 0 || (pcm.length & 1) != 0 || pcm.length > 1_920_000) throw new IllegalArgumentException("Invalid PCM length");
        ByteBuffer b = ByteBuffer.allocate(44 + pcm.length).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(36+pcm.length).put("WAVEfmt ".getBytes(StandardCharsets.US_ASCII));
        b.putInt(16).putShort((short)1).putShort((short)1).putInt(16000).putInt(32000).putShort((short)2).putShort((short)16);
        b.put("data".getBytes(StandardCharsets.US_ASCII)).putInt(pcm.length).put(pcm);
        return b.array();
    }
    private static boolean tag(byte[] b,int p,String s) { if(p+4>b.length)return false; for(int i=0;i<4;i++) if(b[p+i]!=(byte)s.charAt(i))return false; return true; }
    private static int u16(byte[] b,int p) { return (b[p]&255)|((b[p+1]&255)<<8); }
    private static long u32(byte[] b,int p) { return ((long)u16(b,p))|((long)u16(b,p+2)<<16); }
}
