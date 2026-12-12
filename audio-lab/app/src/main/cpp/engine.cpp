#include "engine.h"
#include "whisper.h"
#include <stdexcept>
Engine::Engine(const char* path) {
    auto p = whisper_context_default_params();
    p.use_gpu = false;
    context = whisper_init_from_file_with_params(path, p);
    if (!context) throw std::runtime_error("Whisper model could not be loaded");
}
std::string Engine::detectedLanguage() const {
    const char* lang = whisper_lang_str(whisper_full_lang_id(context));
    return lang ? lang : "unknown";
}
Engine::~Engine() { if (context) whisper_free(context); }
int Engine::decode(const std::vector<float>& pcm, const std::string& language, std::string& output, bool beamSearch) {
    if (pcm.empty() || pcm.size() > 480000) throw std::invalid_argument("PCM must have at most 30 seconds at 16 kHz");
    if (language != "fa" && language != "en" && language != "auto") throw std::invalid_argument("Invalid language");
    if (cancelled.load()) return -99;
    auto p = whisper_full_default_params(beamSearch ? WHISPER_SAMPLING_BEAM_SEARCH : WHISPER_SAMPLING_GREEDY);
    if (beamSearch) p.beam_search.beam_size = 5;
    p.n_threads = 2;
    p.no_context = true;
    p.print_realtime = false; p.print_progress = false; p.print_timestamps = false; p.print_special = false;
    p.language = language.c_str();
    p.abort_callback = [](void* v) -> bool { auto* e = static_cast<Engine*>(v); e->abort_checks.fetch_add(1); const bool stop = e->cancelled.load(); if (stop) e->abort_hits.fetch_add(1); return stop; };
    p.abort_callback_user_data = this;
    const int rc = whisper_full(context, p, pcm.data(), static_cast<int>(pcm.size()));
    if (cancelled.load()) return -99;
    if (rc != 0) return rc;
    output.clear();
    for (int i = 0; i < whisper_full_n_segments(context); ++i) {
        const char* text = whisper_full_get_segment_text(context, i);
        if (text) output += text;
    }
    return 0;
}
