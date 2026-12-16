# Provenance and license record

## Selected engine and model

- **Engine:** [whisper.cpp v1.9.6](https://github.com/ggml-org/whisper.cpp/tree/v1.9.6), commit `96ec4d9823e9d0211944172da35f9f29134af990`, MIT, bundled ggml source under the same project license. Source archive `https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.6`, SHA-256 `7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445`. CPU-only; `WHISPER_CURL`, `GGML_LLAMAFILE`, BLAS, OpenMP and optional backends are disabled. No Sherpa, eSpeak or ONNX runtime is linked into the app by this build.
- **Original weights/tokenizer:** [OpenAI Whisper](https://github.com/openai/whisper/tree/86098128c0b4f24f0e2aa2994de830614b474227) declares code and original weights MIT; official `tiny.pt` SHA-256 is `65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9` from [OpenAI's pinned model URL](https://github.com/openai/whisper/blob/86098128c0b4f24f0e2aa2994de830614b474227/whisper/__init__.py). The OpenAI Hugging Face distribution also has separate Apache-2.0 metadata; it is not the distribution used here.
- **Converted model:** official converter publisher [ggerganov/whisper.cpp at revision 5359861](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/README.md) explicitly declares MIT and identifies the GGML models as OpenAI Whisper conversions. `ggml-tiny-q5_1.bin` contains weights, vocabulary and mel filters in one file; its [pinned LFS SHA-256](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin) is `818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7`, size 32,152,673 bytes. CI checks the downloaded bytes and extracts and rechecks the model in the APK. `.en` weights are not used.
- **Transitive native components:** ggml is built from the same source archive; Android's NDK toolchain and statically linked C++ runtime are separate components. OpenAI and whisper.cpp MIT texts, plus LLVM Apache-2.0-with-exception and libc++ notices, are in `app/src/main/assets/licenses`. Android NDK r27 (`27.0.12077973`) is pinned in Gradle ([official r27 release](https://github.com/android/ndk/releases/tag/r27)); CI reports the produced native shared-library SHA-256 and dynamic dependencies. The NDK toolchain archive SHA-256 and a fully reproducible binary build are not independently verified here. Test-only `espeak-ng`/ffmpeg generate CI audio and are not app dependencies.

### Obtaining / reproducing the conversion

This build uses the upstream published model, not a locally re-converted model. The commands actually used to obtain exact distributable bytes (and verify them) are in `.github/workflows/audio-lab.yml`. The upstream [MIT conversion script](https://github.com/ggml-org/whisper.cpp/blob/v1.9.6/models/convert-pt-to-ggml.py) accepts original `tiny.pt` plus an OpenAI Whisper checkout, includes tokenizer and mel assets, and produces a GGML model. A typical conversion and quantization is:

```sh
# With original tiny.pt and the OpenAI repository pinned above:
python whisper.cpp/models/convert-pt-to-ggml.py tiny.pt whisper ./tiny-export
# Build whisper.cpp v1.9.6 with examples; then:
./build/bin/whisper-quantize ./tiny-export/ggml-model.bin ./tiny-q5_1.bin q5_1
sha256sum ./tiny-q5_1.bin
```

This conversion has **not** been run or shown byte-identical in this project. Python, PyTorch, NumPy and their dependencies would need their own pinned versions, integrity and license review for a fully reproducible conversion toolchain. The upstream model's own published MIT notice and pinned content hash are the basis for the current build; no unstated claim of local conversion is made.

## Previous Sherpa route (not shipped)

Sherpa-ONNX v1.13.8 source is Apache-2.0; its static AAR SHA-256 `b22c3fc1b6a45666d28892bb2f7694beeb77a8362d7ebd77c1a5431ec9435471` was previously verified, but its complete static third-party dependency notices (including possible eSpeak) were not established. The csukuangfj tiny ONNX model has no explicit model card for that conversion. Its members were hash checked previously, not shipped. Converting original Whisper with the [Sherpa exporter](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/scripts/whisper/export-onnx.py) is possible in principle, but its script notes prior code and its exact dependency/runtime and conversion provenance were not fully reviewed here. Therefore this build does not use Sherpa or its ONNX/token files.

Persian Ganji Adabi TTS and its unresolved license ancestry remain outside this STT-only stage. The application has no TTS model.
