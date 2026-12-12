#include "engine.h"
#include <chrono>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <thread>
#include <vector>
#include <stdexcept>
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
int main(int argc,char** argv) {
    if(argc != 4) { std::cerr<<"usage: whisper-real-tests MODEL FA.pcm EN.pcm\n"; return 2; }
    try {
        auto fa=raw(argv[2]), en=raw(argv[3]);
        auto t0=std::chrono::steady_clock::now();
        Engine engine(argv[1]);
        for(auto lang: {std::string("fa"),std::string("en"),std::string("auto")}) {
            std::string text; auto start=std::chrono::steady_clock::now();
            int rc=engine.decode(lang == "fa" ? fa : en,lang,text);
            auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-start).count();
            std::cout<<"language="<<lang<<" status="<<rc<<" ms="<<ms<<" transcript="<<text<<std::endl;
            if(rc || text.empty()) return 3;
        }
        {
            Engine stopEngine(argv[1]); int rc=0; std::string text;
            std::thread decoder([&](){ rc=stopEngine.decode(en,"en",text); });
            std::this_thread::sleep_for(std::chrono::milliseconds(50)); stopEngine.cancel(); decoder.join();
            std::cout<<"cancel_result="<<rc<<std::endl;
            if(rc != -99) return 4;
        }
        for(int i=0;i<100;i++) {
            std::string text; int rc=engine.decode(en,"en",text);
            if(rc) { std::cerr<<"inference="<<i<<" rc="<<rc<<std::endl; return 5; }
        }
        rusage usage{}; getrusage(RUSAGE_SELF,&usage);
        auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-t0).count();
        std::cout<<"real_sequential_inferences=100 completed elapsed_total_ms="<<ms<<" max_rss_kib="<<usage.ru_maxrss<<std::endl;
        return 0;
    } catch(const std::exception& e) { std::cerr<<"error="<<e.what()<<std::endl; return 1; }
}
