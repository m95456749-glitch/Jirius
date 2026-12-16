# ارزیابی مستقل فارسی — میزبان، نه آزمون گوشی

## نتیجه و محدودیت اصلی

artifact بیست‌ودو نمونه‌ای اجرای `49059467897` دوباره برای دانلود درخواست شد و اتصال به فضای ذخیره‌سازی artifact با EOF شکست خورد. مدل `ggml-tiny-q5_1.bin` فعلی نیز در حافظهٔ میزبان پیدا نشد و دانلود قبلی آن شکست خورده بود. بنابراین **نسخهٔ q5 آزمایشگاه audio-lab روی این شش نمونه اجرا نشده است**؛ STT اصلی محصول در مسیر فعلی Groq از `whisper-large-v3` استفاده می‌کند و q5 آزمایشگاهی را نباید موتور فعلی آن نامید. در عوض نسخهٔ جداگانهٔ `Xenova/whisper-tiny` ONNX quantized از بستهٔ npm `sts-whisper-tiny@1.0.0` دریافت شد؛ SHA-256 فایل encoder (`fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e`) و decoder (`6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0`) با فایل‌های منتشرشدهٔ [Xenova encoder](https://huggingface.co/Xenova/whisper-tiny/blob/main/onnx/encoder_model_quantized.onnx) و [decoder](https://huggingface.co/Xenova/whisper-tiny/blob/main/onnx/decoder_model_merged_quantized.onnx) مطابق بود. سایر فایل‌های پیکربندی و tokenizer از همان بستهٔ npm آمده‌اند و تطابق مستقل تک‌تک آنها با upstream بررسی نشده است. این مدل و runtime با `ggml-tiny-q5_1.bin` و whisper.cpp موجود در آزمایش قبلی یکی نیستند؛ نتیجه را به آنها تعمیم ندهید.

## مقایسهٔ مشترک شش نمونه

دو موتور در دو فرایند جدا روی یک میزبان Linux x86_64، Xeon 2.60GHz با دو CPU در دسترس، اجرا شدند. هر دو دقیقاً شش WAV مونو PCM16/16kHz یکسان و متن مرجع یکسان را مصرف کردند؛ `compare_stt.py` پیش از امتیازدهی تطابق ID، SHA-256 هر WAV، مرجع و مدت را کنترل می‌کند. صوت‌ها از همان آرشیو ManaTTS قبلی، SHA-256 `1c3bedc0c65fd20d0d1c885293beba2d7ab5dcd4281e50d6e81698fa7f0a6c7b`، با ffmpeg 7.0.2-static ساخته شدند. نمونه‌ها انتخابی، گفتار خوانده‌شده و از یک گوینده‌اند؛ مراجع با گوش بررسی نشده و هم‌پوشانی با دادهٔ آموزش Vosk نامعلوم است. این نمونه‌ها مستقل از مجموعهٔ ۲۲تایی قبلی هستند و **اعدادشان با نتایج آن مجموعه مستقیماً قابل مقایسه نیست**.

نرمال‌سازی یکسان: NFKC، حروف کوچک، حذف حرکت‌های عربی، یکسان‌سازی ی/ک عربی، نیم‌فاصله به فاصله، حذف نشانه‌گذاری؛ رقم و املای متفاوت یکی نشده‌اند. CER فاصله‌ها را حذف می‌کند. امتیاز micro-aggregate با فاصلهٔ ویرایشی است. شمارش خطای هر ۱۲ خروجیِ دو موتور جداگانه با `jiwer==3.1.0` نیز تطبیق داده شد؛ این کار صحت متن مرجع را اثبات نمی‌کند.

| موتور میزبان | خطای واژه / کل | WER | خطای نویسه / کل | CER | پردازش ۲۷٫۴۱۹ ثانیه صوت | RTF | بارگذاری | اوج RSS فرایند Linux |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Vosk 0.3.45 + آینهٔ small-fa-0.42 | 7/68 | 10.29% | 7/253 | 2.77% | 3.428 s | 0.125 | 0.515 s | 263,044 KiB |
| Whisper tiny ONNX quantized، forced Persian/transcribe، greedy | 477/68 | 701.47% | 1141/253 | 450.99% | 30.660 s | 1.118 | 0.648 s | 1,176,468 KiB |

WER/CER می‌تواند از ۱۰۰٪ بیشتر شود؛ در دو فایل Whisper متن‌های تکراری طولانی تولید کرد و تعداد زیادی insertion داشت. نتیجهٔ شش فایل و ریز همهٔ hypothesisها و خطاها در [`results/stt-six-matched-host.json`](results/stt-six-matched-host.json) ثبت است؛ حذف یا کوتاه‌سازی تکرارها برای بهتر نشان‌دادن امتیاز انجام نشده است. Vosk در همین آزمون بهتر بود، اما علت تکرارهای Whisper و سهم runtime، quantization، پردازشگر و داده روشن نیست. runtimeها و زبان برنامه‌نویسی متفاوت‌اند؛ RSS کل فرایند (نه Android PSS)، یک اجرای متوالی و تنظیمات داخلی threadهای هر موتورند. این اعداد نه benchmark هم‌پیاده‌سازی‌اند و نه تضمین سرعت یا حافظهٔ گوشی.

Whisper: `@xenova/transformers@2.17.2`، `onnxruntime-node@1.14.0`، فارسی اجباری، transcribe، `num_beams=1`، بدون timestamp و بدون post-processing تکرار. مدل از `sts-whisper-tiny@1.0.0` با npm integrity `sha512-kxDUK4JaVwltNa0zR9RH9gRU033teKgKUInnoiVtkDQFDYywsUb18L6+N183cLX1fVEviPBqJ2dw73eLI7X6VA==`؛ اندازهٔ بستهٔ بازشدهٔ مدل و فایل‌های پیکربندی 45,209,734 بایت و دو ONNX روی هم 40,852,675 بایت، بدون runtime. npm با `--ignore-scripts` و override `sharp=0.33.5` نصب شد تا وابستگی تصویر از بسته‌های موجود npm بارگیری شود؛ ورودی تصویر استفاده نشد و کد transformers دست‌نخورده بود. اتصال مدل از راه دور غیرفعال بود. اجرای دیگر با shim غیرفعال‌کنندهٔ تصویر همان شش متن را تولید کرد، ولی زمان و حافظهٔ جدول از اجرای کتابخانهٔ دست‌نخورده است.

## منشأ و اندازهٔ Vosk

[Vosk upstream](https://alphacephei.com/vosk/models) مدل 0.42 کوچک فارسی را Apache-2.0 و آرشیو را تقریباً 53 MB معرفی می‌کند. آرشیو رسمی به‌دلیل محدودیت شبکه دریافت نشد. همهٔ ۱۸ فایل دریافت‌شده از [Parspeak، commit `188bdf502aab87852c89c1cff9eb4c82c1dd4234`](https://github.com/omid3098/Parspeak/tree/188bdf502aab87852c89c1cff9eb4c82c1dd4234/models/vosk-model-small-fa-0.42) با blob Git و اندازهٔ همان commit تطبیق داده شدند؛ SHA-256 همه در [`results/vosk-mirror-file-hashes.json`](results/vosk-mirror-file-hashes.json) است. ساختار و اندازه‌های تقریبی با [فهرست محتویات منتشرشده توسط آینهٔ مستقل](https://huggingface.co/csukuangfj/vosk-models/blob/363b028257cfb5d80c41f2753c5fd762db82b395/asr/fa/vosk-model-small-fa-0.42.md) سازگار است، **ولی این تطابق ساختاری اثبات همسانی بایت‌ها با آرشیو رسمی نیست**. مدل آینه‌ای بازشده برای inference بدون پوشهٔ test و README، 100,717,636 بایت است. تا دانلود و مقایسهٔ آرشیو رسمی، این مدل را وارد محصول نکنید.

## بستهٔ شنیداری tiny-ava

بستهٔ مستقل `tiny-ava-fa-listening-v1.zip` شامل ۱۲ WAV واقعی مونو PCM16/24kHz، متون کوتاه و بلند، پرسشی و خبری، حروف هم‌آوا، ژ، اضافه، محاوره و عدد است. متن، مدت، زمان G2P و TTS هر نمونه، SHA فایل و فرمت در `report.json`؛ فرم ارزیابی شنیداری در `scorecard.csv` و مجوز/attribution در `README.txt` داخل بسته است. زمان سنتز نمونه‌ها پس از بارگذاری بین 0.295 تا 2.896 ثانیه بود؛ هر نمونه در یک فرایند Node جدا اجرا شد و زمان دیوار شامل بارگذاری نیز جداگانه ثبت شده است. کل مدت صدا 55.628 ثانیه. فایل‌ها توسط انسان شنیده یا نمره‌گذاری نشده‌اند؛ طبیعی‌بودن، تلفظ صحیح و کیفیت قابل‌قبول ثابت نشده است. جمع دارایی‌های مدل، دو G2P و واژه‌نامه 48,253,760 بایت، بدون runtime است. برای تولید، `onnxruntime-web@1.20.1` و کد worker و وزن‌های هش‌سنجی‌شدهٔ [tiny-ava commit `188fd27c7df8a3672f06ccc172885916256b87e6`](https://github.com/mallahyari/tiny-ava/tree/188fd27c7df8a3672f06ccc172885916256b87e6) لازم است؛ **هیچ‌یک در بستهٔ شنیداری یا Git اضافه نشده‌اند**. جزئیات اجرای میزبان در [`results/tiny-ava-listening-host.json`](results/tiny-ava-listening-host.json) است.

بالادست وزن tiny-ava را CC BY 4.0 با attribution «Powered by tiny-ava (Mehdi Allahyari / OncillaAI)» و لینک به [model card](https://huggingface.co/mehdi-hf/tiny-ava)، کد را Apache-2.0 و G2P را MIT معرفی می‌کند. مجوز و منشأ همهٔ اجزا/داده‌ها قبل از توزیع محصول باید مجدداً بررسی شود. نمونهٔ صوتی ایجادشده صرفاً برای آزمون است و مقایسهٔ شنیداری با Sherpa/Piper انجام نشده است.

## Android ARM64 و انتخاب

- [اسکریپت ساخت upstream Vosk](https://github.com/alphacep/vosk-api/blob/master/android/lib/build-vosk.sh) هدف `arm64-v8a` دارد؛ [دموی Android](https://github.com/alphacep/vosk-android-demo/blob/master/app/build.gradle) وابستگی Vosk Android و JNA را نشان می‌دهد. این بررسی سورس است، نه اجرای مدل روی گوشی. اندازهٔ AAR نهایی و RAM/بارگذاری/RTF اندروید در این کار اندازه‌گیری نشده‌اند.
- [سورس Android tiny-ava](https://github.com/mallahyari/tiny-ava/blob/188fd27c7df8a3672f06ccc172885916256b87e6/android-app/app/build.gradle.kts) هدف `arm64-v8a` و `onnxruntime-android:1.20.0` را نشان می‌دهد؛ [engine](https://github.com/mallahyari/tiny-ava/blob/188fd27c7df8a3672f06ccc172885916256b87e6/android-app/app/src/main/java/com/oncillaai/tinyava/engine/TinyAvaEngine.kt) سه ONNX را بارگذاری می‌کند و به دیسک برنامه کپی می‌کند. اندازهٔ نهایی وابستگی، تأثیر کپی داده، PSS، سرعت و زمان بارگذاری ARVO روی ARM64 اندازه‌گیری نشده‌اند. اجرای WASM روی میزبان معادل اجرای Android نیست.
- **پیشنهاد مشروط:** Vosk را برای آزمون آفلاین بعدی اولویت دهید، نه برای جایگزینی محصول؛ چون روی شش نمونهٔ مشترک بهتر از نسخهٔ ONNX آزمایشی بود. تطابق مدل رسمی، q5 فعلی، دادهٔ مکالمه‌ای چندگوینده و آزمون گوشی هنوز مانع تصمیم نهایی‌اند. tiny-ava نامزد شنیدن است، نه صدای تأییدشده. مسیر قبلی Sherpa/Piper حذف یا بازنویسی نشده و بدون فایل/مجوز قابل‌راستی‌آزمایی و مقایسهٔ شنیداری نمی‌توان آن را برتر دانست. Groq حفظ شده است؛ استفادهٔ آن تابع حساب/سهمیه است و در این آزمایش فراخوانی یا سرویس پولی جدیدی فعال نشد. barge-in واقعی و AEC همچنان نیازمند آزمون صوتی‌اند.

## بازتولید

ابزارها دادهٔ خصوصی را ارسال نمی‌کنند؛ خروجی benchmark حاوی متن مرجع و تشخیص است، در صورت استفاده با گفتار خصوصی آن را محرمانه نگه دارید. از نسخه‌های مشخص، مدل‌های محلی و محیط مستقل استفاده کنید؛ داده و مدل را در Git قرار ندهید.

1. آرشیو pinned ManaTTS را با Git blob `15ff8f08b433698c13b79aa2c88fbb77ec94487b` دریافت و checksum بالا را بررسی کنید. `python3 audio-lab/ci/prepare_mana_six.py /path/mana.zip /tmp/mana --ffmpeg /path/ffmpeg`.
2. پوشهٔ Vosk و `vosk==0.3.45` را فراهم کنید. `python3 audio-lab/ci/bench_vosk.py /tmp/mana/manifest.json /path/vosk /tmp/vosk.json`.
3. `sts-whisper-tiny@1.0.0` را با npm pack بدون اسکریپت نصب و SHAهای ONNX بالا را کنترل کنید؛ `@xenova/transformers@2.17.2` و `onnxruntime-node@1.14.0` را در محیط موقت نصب کنید. `node audio-lab/ci/bench_whisper_onnx.mjs /path/to/@xenova/transformers/src/transformers.js /path/to/models/Xenova/whisper-tiny /tmp/mana/manifest.json /tmp/whisper.json`.
4. `python3 audio-lab/ci/compare_stt.py /tmp/vosk.json /tmp/whisper.json /tmp/comparison.json`.
5. مراحل دانلود محلی tiny-ava در `README.md` همین پوشه است؛ سپس `NODE_PATH=/path/to/node_modules python3 audio-lab/ci/make_tiny_ava_suite.py /path/to/assets-root /path/to/worker.js /tmp/tiny-ava-fa-listening.zip`.

`python3 -m unittest discover -s audio-lab/ci -p 'test_compare_stt.py' -v` و تست‌های `test_bench_vosk.py` و `test_metric_integrity.py` منطق تطابق/امتیاز را جداگانه بررسی می‌کنند. مجموعهٔ کامل، مجوز میکروفون، AEC و ۲۰ نوبت واقعی روی Redmi همچنان تست نشده‌اند.
