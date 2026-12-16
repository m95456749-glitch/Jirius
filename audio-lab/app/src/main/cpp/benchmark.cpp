#include "engine.h"
#include <chrono>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <vector>
#include <sys/resource.h>
int main(int argc, char** argv) {
    if (argc != 2) return 2;
    try {
        Engine e(argv[1]); std::string lang, path, strategy;
        while (std::cin >> lang >> path >> strategy) {
            if (strategy != "greedy" && strategy != "beam5") throw std::runtime_error("Bad strategy");
            std::ifstream f(path,std::ios::binary);
            if(!f) throw std::runtime_error("PCM open failed");
            std::vector<unsigned char> b((std::istreambuf_iterator<char>(f)),{});
            if(b.empty() || (b.size()&1) || b.size()>960000) throw std::runtime_error("Bad PCM");
            std::vector<float> pcm(b.size()/2);
            for(size_t i=0;i<pcm.size();i++) pcm[i]=static_cast<int16_t>(b[2*i] | (b[2*i+1]<<8))/32768.0f;
            std::string out; auto t=std::chrono::steady_clock::now();
            int rc=e.decode(pcm,lang,out,strategy == "beam5");
            auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-t).count();
            if(rc) throw std::runtime_error("decode failed: "+std::to_string(rc));
            for(char& c:out) if(c=='\n'||c=='\r'||c=='\t') c=' ';
            std::cout<<lang<<'\t'<<e.detectedLanguage()<<'\t'<<ms<<'\t'<<out<<std::endl;
        }
        rusage usage{}; getrusage(RUSAGE_SELF,&usage);
        std::cerr << "BENCHMARK_MAX_RSS_KIB=" << usage.ru_maxrss << std::endl;
    } catch(const std::exception& e) { std::cerr<<e.what()<<std::endl; return 1; }
}
