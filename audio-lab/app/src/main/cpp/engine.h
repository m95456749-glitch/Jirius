#pragma once
#include <atomic>
#include <cstdint>
#include <string>
#include <vector>
struct whisper_context;
class Engine {
public:
    explicit Engine(const char* path);
    ~Engine();
    Engine(const Engine&) = delete;
    Engine& operator=(const Engine&) = delete;
    int decode(const std::vector<float>& pcm, const std::string& language, std::string& output);
    void cancel() { cancelled.store(true); }
    uint64_t abortChecks() const { return abort_checks.load(); }
private:
    whisper_context* context = nullptr;
    std::atomic<bool> cancelled{false};
    std::atomic<uint64_t> abort_checks{0};
};
