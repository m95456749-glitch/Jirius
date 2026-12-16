#include "engine.h"
#include <chrono>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <thread>
#include <vector>
#include <stdexcept>
#include <sstream>
#include <sys/resource.h>
static std::vector<float> raw(const char* path) {
    std::ifstream f(path,std::ios::binary);
    if(!f) throw std::runtime_error("Cannot open PCM file");
    std::vector<unsigned char> b((std::istreambuf_iterator<char>(f)),{});
    if (b.empty() || (b.size() & 1) || b.size() > 960000) throw std::runtime_error("Invalid PCM file");
    std::vector<float> out(b.size()/2);
    for(size_t i=0;i<out.size();i++) out[i]=static_cast<int16_t>(b[2*i] | (b[2*i+1]<<8))/32768.0f;
    return out;
}
static long rssKiB() {
    std::ifstream f("/proc/self/status"); std::string line;
    while(std::getline(f,line)) if(line.rfind("VmRSS:",0)==0) { std::istringstream s(line.substr(6)); long n=0; s>>n; return n; }
    return -1;
}
int main(int argc,char** argv) {
    if(argc != 4) { std::cerr<<"usage: whisper-real-tests MODEL FA.pcm EN.pcm\n"; return 2; }
    try {
        auto fa=raw(argv[2]), en=raw(argv[3]);
        auto t0=std::chrono::steady_clock::now();
        Engine engine(argv[1]);
        const auto load_ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-t0).count();
        std::cout<<"model_load_ms="<<load_ms<<std::endl;
        for(auto item: {std::pair<std::string,bool>{"fa",true}, {"en",false}, {"auto",true}, {"auto",false}}) {
            const auto& lang=item.first;
            std::string text; auto start=std::chrono::steady_clock::now();
            int rc=engine.decode(item.second ? fa : en,lang,text);
            auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-start).count();
            std::cout<<"language="<<lang<<" input="<<(item.second ? "fa" : "en")<<" status="<<rc<<" ms="<<ms<<" transcript="<<text<<std::endl;
            if(rc || text.empty()) return 3;
        }
        {
            Engine stopEngine(argv[1]); int rc=0; std::string text;
            std::thread decoder([&](){ rc=stopEngine.decode(en,"en",text); });
            auto deadline=std::chrono::steady_clock::now()+std::chrono::seconds(30);
            while (stopEngine.abortChecks()==0 && std::chrono::steady_clock::now()<deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            const auto checks=stopEngine.abortChecks();
            auto cancelStart=std::chrono::steady_clock::now();
            stopEngine.cancel(); decoder.join();
            auto cancelMs=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-cancelStart).count();
            std::cout<<"cancel_latency_ms="<<cancelMs<<" cancel_result="<<rc<<" callback_checks_before_cancel="<<checks<<" native_abort_callback_hits="<<stopEngine.abortHits()<<std::endl;
            if(rc != -99 || checks == 0 || stopEngine.abortHits() == 0) return 4;
        }
        const auto rss_before=rssKiB();
        for(int i=0;i<100;i++) {
            std::string text; int rc=engine.decode(en,"en",text);
            if(rc) { std::cerr<<"inference="<<i<<" rc="<<rc<<std::endl; return 5; }
        }
        const auto rss_after=rssKiB();
        rusage usage{}; getrusage(RUSAGE_SELF,&usage);
        auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-t0).count();
        std::cout<<"real_sequential_inferences=100 completed elapsed_total_ms="<<ms<<" rss_before_kib="<<rss_before<<" rss_after_kib="<<rss_after<<" max_rss_kib="<<usage.ru_maxrss<<std::endl;
        return 0;
    } catch(const std::exception& e) { std::cerr<<"error="<<e.what()<<std::endl; return 1; }
}
