#include <jni.h>
#include "engine.h"
#include <memory>
#include <stdexcept>
#include <vector>
static void fail(JNIEnv* env, const char* type, const char* message) {
    jclass c = env->FindClass(type); if (c) env->ThrowNew(c, message);
}
extern "C" JNIEXPORT jlong JNICALL Java_org_arvo_audiolab_NativeWhisper_create(JNIEnv* e, jclass, jstring path) {
    if (!path) { fail(e,"java/lang/IllegalArgumentException","Missing model path"); return 0; }
    const char* p = e->GetStringUTFChars(path, nullptr); if (!p) return 0;
    try { auto* engine = new Engine(p); e->ReleaseStringUTFChars(path,p); return reinterpret_cast<jlong>(engine); }
    catch (const std::exception& ex) { e->ReleaseStringUTFChars(path,p); fail(e,"java/lang/IllegalStateException",ex.what()); return 0; }
}
extern "C" JNIEXPORT void JNICALL Java_org_arvo_audiolab_NativeWhisper_cancelNative(JNIEnv*, jclass, jlong handle) {
    if (handle) reinterpret_cast<Engine*>(handle)->cancel();
}
extern "C" JNIEXPORT jlong JNICALL Java_org_arvo_audiolab_NativeWhisper_abortChecks(JNIEnv*, jclass, jlong handle) {
    return handle ? static_cast<jlong>(reinterpret_cast<Engine*>(handle)->abortChecks()) : 0;
}
extern "C" JNIEXPORT jlong JNICALL Java_org_arvo_audiolab_NativeWhisper_abortHits(JNIEnv*, jclass, jlong handle) {
    return handle ? static_cast<jlong>(reinterpret_cast<Engine*>(handle)->abortHits()) : 0;
}
extern "C" JNIEXPORT void JNICALL Java_org_arvo_audiolab_NativeWhisper_release(JNIEnv*, jclass, jlong handle) {
    delete reinterpret_cast<Engine*>(handle);
}
extern "C" JNIEXPORT jbyteArray JNICALL Java_org_arvo_audiolab_NativeWhisper_run(JNIEnv* e, jclass, jlong handle, jbyteArray pcm, jstring language) {
    if (!handle || !pcm || !language) { fail(e,"java/lang/IllegalArgumentException","Missing input"); return nullptr; }
    jsize len = e->GetArrayLength(pcm);
    if (len <= 0 || (len & 1) || len > 960000) { fail(e,"java/lang/IllegalArgumentException","Invalid PCM"); return nullptr; }
    std::vector<jbyte> bytes(len); e->GetByteArrayRegion(pcm,0,len,bytes.data()); if (e->ExceptionCheck()) return nullptr;
    std::vector<float> samples(len/2);
    for (int i=0;i<len/2;++i) {
        auto lo = static_cast<unsigned char>(bytes[2*i]); auto hi = static_cast<unsigned char>(bytes[2*i+1]);
        samples[i] = static_cast<int16_t>(lo | (static_cast<unsigned>(hi) << 8)) / 32768.0f;
    }
    const char* lang=e->GetStringUTFChars(language,nullptr); if(!lang) return nullptr;
    try {
        std::string output;
        int rc=reinterpret_cast<Engine*>(handle)->decode(samples,lang,output);
        e->ReleaseStringUTFChars(language,lang);
        if(rc == -99) { fail(e,"java/util/concurrent/CancellationException","Transcription cancelled"); return nullptr; }
        if(rc != 0) { fail(e,"java/lang/IllegalStateException",("Whisper decode failed: " + std::to_string(rc)).c_str()); return nullptr; }
        jbyteArray result=e->NewByteArray(static_cast<jsize>(output.size()));
        if(result) e->SetByteArrayRegion(result,0,static_cast<jsize>(output.size()),reinterpret_cast<const jbyte*>(output.data()));
        return result;
    } catch(const std::exception& ex) { e->ReleaseStringUTFChars(language,lang); fail(e,"java/lang/IllegalStateException",ex.what()); return nullptr; }
}
