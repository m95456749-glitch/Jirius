package org.arvo.audiolab;

/** No implementation is silently substituted when a model is absent. */
final class Engines {
    enum Language { FA, EN, AUTO }
    interface Recognizer extends AutoCloseable { String recognize(byte[] pcm16le, Language language) throws Exception; void close(); }
    interface Synthesizer extends AutoCloseable { byte[] synthesize(String text) throws Exception; void stop(); void close(); }
    private Engines() {}
}
