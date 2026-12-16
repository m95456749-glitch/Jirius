# STT فارسی: نتیجهٔ واقعی تک‌نمونه‌ای و توقف معیار چندگوینده

## وضعیت و محدودیت اصلی

شروع این مرحله: شاخهٔ `arena/758b37b1-jirius`، commit `e9e798a795414564b565749e195a505d333f1ac0`، worktree پاک و برابر remote. **بنچمارک درخواستی چندگوینده هنوز انجام نشده است.** پیشرفت تخمینی مرحله: **۲۵٪**، برآورد مدیریتی نه تعداد تست. یک قطعهٔ دیگر با مرجع مستقل، و ابزار گروه‌بندی برای کار آینده فراهم شد؛ این یک قطعه جانشین دادهٔ چندگوینده یا محاورهٔ واقعی نیست.

## منبع، مجوز و داده

- [Google FLEURS](https://huggingface.co/datasets/google/fleurs)، [مقالهٔ مجموعه](https://arxiv.org/abs/2205.12446)، نسخهٔ `70bb2e84b976b7e960aa89f1c648e09c59f894dd`، `fa_ir` و split `validation`؛ مجوز [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). داده شامل گفتار طبیعیِ خوانده‌شده از متن ترجمه‌شدهٔ انسانی است؛ مقاله کنترل کیفیت بالادستی را توصیف می‌کند. این پروژه به صوت گوش نداده و تطابق این قطعه را مستقلاً با بازشنوی تأیید نکرده است. گفتار خودجوش نیست و برچسب هویت گوینده در این نمونه وجود ندارد؛ یک گوینده، شناسهٔ ناشناس نامعلوم، بدون محاورهٔ قابل‌سنجش. هیچ استنباطی دربارهٔ گوینده انجام نشده است.
- فایل `10049006222377318397.wav` (شناسهٔ متن 1567)، دقیقاً از [آینهٔ GitHub در commit ثابت](https://github.com/aliabedi1/persian-transcriber/blob/6bbd6ca262981479c4a37cb5db59cb1d1908036f/tests/fixtures/persian-fleurs.wav)، با [بیانیهٔ منبع همان آینه](https://github.com/aliabedi1/persian-transcriber/blob/6bbd6ca262981479c4a37cb5db59cb1d1908036f/tests/fixtures/README.md). Git blob `4d0fd8a4a772aa9a0f1fd27c5b807c418e65a90a`، SHA-256 منبع `1d61a7c35bd23de657aac5d557036e170ff8733ecae4616271e52f8514b4c61f`، 610618 بایت، float32، 16kHz، یک کانال، 9.54 ثانیه. این انتخاب بر اساس دسترسی آینه انجام شده، تصادفی یا نماینده نیست.
- مرجع خام upstream از [پاسخ ردیف‌های dataset-server](https://datasets-server.huggingface.co/filter?dataset=google%2Ffleurs&config=fa_ir&split=validation&where=%22num_samples%22%3D152640&length=100) با تطبیق نام و طول؛ مقدار `raw_transcription` دقیقاً حفظ شده است: «بزرگترین مسابقه سال در ماه دسامبر در زمین‌های چوگان «لاس کانیتاس» اتفاق می‌افتد.» این متن خروجی هیچ‌یک از موتورهای ما نیست. کیفیت مرجع برای همین قطعه مستقلاً تأیید شنیداری نشده است.
- برای سازگاری هر دو موتور همان فایل به PCM16 تبدیل شد: گردکردن به نزدیک‌ترین عدد صحیح با ties-to-even و اشباع، بدون تغییر نرخ/کانال. SHA-256 خروجی `f5236b79e3049b624b3b604a7aecc8628a18aee32d9bb9300de37ed4d4c188cb`. هر دو گزارش دقیقاً همین هش، مرجع و طول را دارند. فایل صوتی داخل Git اضافه نشده است.

### نامزد چندگوینده، هنوز نه نتیجه

[Neyshekar v6](https://github.com/amirivojdan/neyshekar) با CC0، شناسه‌های ناشناس گوینده، گفتار خوانده‌شده و بررسی انسانی بالادستی تطابق صوت/متن، نامزد مناسب است؛ بعضی متن‌ها محاوره‌ای‌اند اما ضبط‌ها مکالمهٔ خودجوش نیستند و برچسب محاوره rule-based است، نه تأیید انسانی. [بازنشر test](https://huggingface.co/datasets/sananazari/Neyshekar) پیش‌نمایش متن و گوینده دارد، ولی shard صوتی این نوبت در میزبان در دسترس نبود؛ دانلودهای مستقیم پیشین با TLS EOF و محدودیت شبکه شکست خوردند. اسکریپت قدیمی `neyshekar.py` برای ۲۲ ID از shard با SHA پین‌شده آماده است، اما تا تهیهٔ خود shard و بازاجرای متریک مشترک نباید نتایج تاریخی را با این ارزیابی مقایسه کرد. برای گوینده یا زیرگروه محاوره در این مرحله نتیجه‌ای وجود ندارد.

## نتیجهٔ واقعی یک اجرای متوالی CPU میزبان

Linux x86_64، Intel Xeon 2.60 GHz، دو CPU در دسترس، Python 3.11.2 و Node v22.22.3؛ نه Android/ARM64 و نه Redmi 13X. نرمال‌سازی برای هر دو یکسان است: NFKC، lowercase، حذف اعراب عربی، نگاشت ی/ک، فاصله به‌جای نیم‌فاصله، حذف punctuation؛ اعداد و املا همسان‌سازی نشده و CER بدون فاصله است. تعداد خطا جمع می‌شود و بر تعداد واحدهای مرجع تقسیم می‌شود؛ insertion بدون سقف می‌تواند خطا را از ۱۰۰٪ بالاتر ببرد. load جدا از decode و RSS کل فرایند است.

| موتور، وضعیت | WER | CER | decode / RTF | load | RSS اوج Linux | CPU میانگین کل فرایند | مدل | آفلاین |
|---|---:|---:|---:|---:|---:|---:|---|---|
| Vosk 0.3.45، آینهٔ small-fa-0.42 | 4/15 = 26.67٪ | 4/63 = 6.35٪ | 0.868s / 0.091 | 0.542s | 258180 KiB | 1.012 هسته | فایل‌های لازم آینه 100717636 بایت، بدون runtime | بله پس از تهیه مدل |
| Xenova Whisper tiny quantized ONNX، transformers.js 2.17.2 | 128/15 = 853.33٪ | 408/63 = 647.62٪ | 9.881s / 1.036 | 0.669s | 1000076 KiB | 1.096 هسته | دایرکتوری موجود 45213746 بایت، بدون runtime | بله پس از تهیه مدل |
| Groq Whisper large-v3 | اجرا نشد | — | — | — | — | — | سمت سرویس | خیر |
| Google Speech v2 chirp_2 | اجرا نشد | — | — | — | — | — | سمت سرویس | خیر |
| whisper.cpp tiny q5_1 | مدل در محیط موجود نبود؛ اجرا نشد | — | — | — | — | — | فایل پین‌شده 32152673 بایت | پس از تهیه مدل |

نتیجهٔ ONNX تکرار طولانی دارد؛ علت مشخص نشده و این پیاده‌سازی **معادل q5، Groq یا محصول نیست**. نتایج یک قطعه ناپایدار و غیرقابل‌تعمیم‌اند؛ جدول انتخاب موتور نیست. بایت‌های مدل Vosk آینه‌اند و تطبیق با ZIP رسمی ثابت نشده است. زمان CPU و wall کامل فرایند در [`results/fleurs-one-process-host.json`](results/fleurs-one-process-host.json)، دادهٔ خام از جمله کل خروجی تکراری و متن مرجع در [`results/fleurs-one-vosk-host.json`](results/fleurs-one-vosk-host.json)، [`results/fleurs-one-whisper-onnx-host.json`](results/fleurs-one-whisper-onnx-host.json) و امتیازدهی جفت‌شده در [`results/fleurs-one-matched-host.json`](results/fleurs-one-matched-host.json) حفظ شده‌اند. داده‌های شش قطعهٔ Mana تک‌گوینده و محدودیت‌های آنها جداگانه در [تصمیم قبلی](STT_DECISION_FA.md) آمده‌اند؛ با این یک قطعه به‌عنوان معیار چندگوینده ادغام نشده‌اند.

## هزینه و تصمیم مشروط

[Groq](https://console.groq.com/docs/speech-to-text) برای large-v3 نرخ توسعه‌دهنده 0.111 دلار/ساعت صوت و حداقل ۱۰ ثانیه قابل‌صورتحساب در درخواست و سقف فایل free tier برابر 25MB اعلام می‌کند؛ سهمیهٔ واقعی حساب و رایگان‌بودن آن اینجا احراز نشده است. [Google](https://cloud.google.com/speech-to-text/pricing) برای Standard V2 در پلهٔ پایه 0.016 دلار/دقیقه اعلام می‌کند؛ billing/اعتبار حساب و نرخ مؤثر `chirp_2` در پیکربندی واقعی باید بررسی شود. **هیچ صوتی به cloud ارسال نشد و تماس هزینه‌زا انجام نشد.** هیچ کلید یا اطلاعات خصوصی در مخزن نیست.

مسیر موجود Groq را به‌عنوان اصلی آنلاینِ مشروط و Google را به‌عنوان fallback آنلاینِ مشروط حفظ می‌کنیم، نه به ادعای برتری ثابت‌شده؛ Vosk و q5 فقط نامزدهای تحقیقاتی آفلاین‌اند، نه آمادهٔ ادغام. هیچ موتور STT یا TTS تغییر نکرد. انتخاب شنیداری قبلی کاربر برای TTS، tiny-ava/Mana با fallback Piper است، اما به معنای اثبات عملکرد یا اجازهٔ ادغام بدون آزمون لازم نیست. مرز STT مستقل از TTS و حریم خصوصی حفظ شود.

## بازتولید

دریافت آینه به شیوهٔ قابل‌راستی‌آزمایی و بدون دانلود مدل تازه، با دسترسی GitHub:

```sh
mkdir -p /tmp/fleurs-one
gh api repos/aliabedi1/persian-transcriber/git/blobs/4d0fd8a4a772aa9a0f1fd27c5b807c418e65a90a --jq .content | base64 -d > /tmp/fleurs-one/source.wav
sha256sum /tmp/fleurs-one/source.wav
python3 audio-lab/ci/prepare_fleurs_fixture.py /tmp/fleurs-one/source.wav /tmp/fleurs-one/prepared
# مدل و runtime محلیِ قبلاً تهیه‌شده؛ هیچ مدل یا کلیدی در Git نیست:
PYTHONPATH=/path/to/vosk-deps python3 audio-lab/ci/bench_vosk.py /tmp/fleurs-one/prepared/manifest.json /path/to/vosk-model /tmp/fleurs-one/vosk.json
node audio-lab/ci/bench_whisper_onnx.mjs /path/to/transformers.js /path/to/whisper-tiny /tmp/fleurs-one/prepared/manifest.json /tmp/fleurs-one/onnx.json
python3 audio-lab/ci/compare_stt.py /tmp/fleurs-one/vosk.json /tmp/fleurs-one/onnx.json /tmp/fleurs-one/comparison.json
```

اسکریپت تبدیل SHA منبع و ساختار صوت را پیش از آماده‌سازی کنترل می‌کند؛ اسکریپت مقایسه اختلاف شناسه، هش، مرجع یا طول را رد می‌کند. مدل ONNX پین‌شده در خود benchmark بررسی می‌شود؛ برای Vosk باید مدل و منشأ جداگانه بررسی شوند (`verify_vosk_archive.py`). اعداد زمان و مصرف در تکرارها تغییر می‌کنند.

برای مجموعهٔ آینده، `group_matched_stt.py FIRST SECOND METADATA OUTPUT` علاوه بر کنترل جفت‌ها، متادیتای JSON شامل `id`, `speaker_id`, `register` را دقیقاً برای همهٔ IDها می‌خواهد؛ register فقط `standard`, `colloquial`, `unknown` است. باید منشأ و روش برچسب‌گذاری ثبت شود؛ برنامه به‌تنهایی گوینده یا محاوره را شناسایی نمی‌کند. آمار هر گوینده و زیرگروه از جمع خطاها و مخرج‌ها به دست می‌آید؛ `unknown` حذف نمی‌شود. این ابزار با fixture تست شده، نه با ادعای آزمایش چندگوینده.

## تست‌های این مرحله

- هر دو استنتاج جدول واقعاً و به‌ترتیب روی همان WAV در میزبان اجرا شدند؛ هیچ‌یک mock یا آزمایش دستگاه نیست.
- `PYTHONPATH=audio-lab/ci python3 -m unittest -v test_prepare_fleurs_fixture test_group_matched_stt test_compare_stt test_bench_vosk test_metric_integrity test_verify_vosk_archive`: هر ۲۴ تست موفق؛ تست‌های تبدیل و گروه‌بندی از دادهٔ ساختگی استفاده می‌کنند و نتیجهٔ کیفیت نیستند. `git diff --check` نیز موفق بود. اجرای اولیهٔ تست‌ها به‌علت نام اشتباه ماژول `test_score_normalization_audit` خطای import داد؛ پس از اصلاح نام به `test_metric_integrity` کل مجموعه موفق شد.

## کار باقیمانده و گیت ادغام

1. مجموعهٔ واقعاً قابل‌دسترسی، چندگوینده، مجوزدار با مرجع انسانی قابل‌اعتماد و انتخاب پیش از استنتاج؛ نمونهٔ محاورهٔ خوانده‌شده از مکالمهٔ خودجوش تفکیک شود. هش صوت/مرجع و گوینده ثبت شود و تطابق محلی با بازشنوی تأیید شود.
2. هر چهار موتور را بر همان صوت‌ها و نرمال‌سازی مشترک اجرا؛ نسخه/تنظیم و خروجی خام، WER/CER کلی و هر گوینده/رجیستر، latency، RTF، CPU/RAM، حجم و هزینه ثبت و تکرار شود. ابتدا سهمیه یا اجازهٔ هزینه و رضایت انتقال صوت تأیید شود.
3. منشأ رسمی Vosk، اجرای ARM64 و تست واقعی Redmi، مجوز میکروفون، لغو، حافظه، ۲۰ نوبت و fallback به‌صورت واقعی بررسی شود. بدون این شواهد انتخاب یا ادغام موتور آفلاین نهایی متوقف است. مدل سنگین، APK و CI جدید در این مرحله تولید نشدند.
