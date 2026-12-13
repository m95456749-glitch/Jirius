# پیگیری شناسهٔ گوینده و عیب‌یابی Whisper — ناقص

این گزارش ادامهٔ `CV37_HOST_EVALUATION_FA.md` است، نه یک benchmark چندگوینده‌ای. نتیجهٔ پذیرش: **۰ فایل دارای شناسهٔ گویندهٔ قابل اثبات در مجموعهٔ موجود؛ corpus جایگزین به محیط محاسبه نرسید؛ ارزیابی به تفکیک گوینده انجام نشد.** شناسه‌ها ناشناس‌اند؛ هیچ کوششی برای شناسایی افراد یا خوشه‌بندی صداها انجام نشده است. برآورد مدیریتی پیشرفت کل مرحله: **۷۰٪**، نه درصد اندازه‌گیری‌شده از کیفیت محصول.

## بازیابی منشأ و گزینه‌های جایگزین

- منشأ ۳۷ فایل به commit `c57dcac75091ba968972d97c6a028ed964f9e688` پروژهٔ [Sokhan](https://github.com/Abolfazlrwm/sokhan) بررسی شده است. اسکریپت `benchmarks/extend_fixture.py` همان revision برای نمونه‌های افزوده‌شده فقط ستون‌های `audio` و `text` آینه را می‌خواند، فایل bytes را ذخیره می‌کند و امکان اصلاح متن پس از بازشنوی را پیش‌بینی می‌کند. نام ۲۵ نمونهٔ افزوده‌شده دیگر نام مسیر اصلی آینه نیست؛ انطباق متن به‌تنهایی اثبات اتصال فایل به گوینده نیست. رونوشت موجود نسخهٔ fixture است؛ نمی‌توان آن را در همهٔ موارد معادل رونوشت تغییرنیافتهٔ CV دانست. انتخاب upstream با بازبینی و agreement همراه بوده و نمایندهٔ تصادفی جامعه نیست.
- نکتهٔ جدید: آینهٔ [CV26 clean، revision 797c1e6](https://huggingface.co/datasets/pymmdrza/Common-Voice-Speech-26.0-Persian-Clean/tree/797c1e69eb0c70283e07975bbb5dc9732ab963e9/reports) علاوه بر manifestهای بدون شناسه، `reports/kept.csv`، به حجم ۱۵٬۰۴۲٬۸۹۷ بایت و SHA256 `f3633e017ec5342201cd7ca68b6dbacdf0a781bb50a756b95fd7c91d1e303b09` دارد. ساختار گزارش `rejected_after_audio.csv` همان انتشار شامل `client_id`, `source_audio`, `output_audio`, `text` است؛ **هنوز ساختار یا محتوای kept تأیید نشده**. این فایل یک مسیر امیدبخش برای اتصال به ۱۲ نام اصلیِ حفظ‌شده است، نه اتصال تأییدشده برای هیچ‌یک. دریافت `kept.csv` از ابزار صفحه HTTP 500 بود و دسترسی مستقیم محیط به Hugging Face با TLS EOF شکست خورد. `speakers.csv` فقط آمار هر گوینده است و رابطهٔ کلیپ را اثبات نمی‌کند. برای ۲۵ نام بازنام‌گذاری‌شده لازم است ابتدا bytes صوت آینه با bytes فایل fixture تطبیق داده و سپس `output_audio` دقیقاً به ردیف kept متصل شود؛ بازشنوی upstream یا مشابهت متن جای این اتصال نیست.
- [Neyshekar v6](https://arxiv.org/html/2609.14542) دارای شناسهٔ contributor هر کلیپ و مجوز CC0 است؛ متادیتای [test mirror](https://datasets-server.huggingface.co/first-rows?dataset=sananazari%2FNeyshekar&config=default&split=test) عملاً چند شناسهٔ متفاوت و URL صوت همان ردیف را نشان می‌دهد. خود فایل‌های صوتی از محیط اجرا به دلیل محدودیت شبکه قابل دریافت نبودند؛ دیدن متادیتا معادل داشتن فایل نیست. [Zenodo v6](https://zenodo.org/records/22223171) فایل کامل چندگیگابایتی دارد و دریافت نشد. منبع v4 به هشدار ناهماهنگی متن/صوت نباید جایگزین شود.
- [Higgs Multilingual Eval fa](https://datasets-server.huggingface.co/first-rows?dataset=bosonai%2FHiggs-Multilingual-Eval&config=fa&split=test) هم گزینهٔ آینده است: `source=cv22`، `source_id`، `speaker_id`، `prompt_audio` و `prompt_text` را در یک ردیف نشان می‌دهد؛ `text_to_synthesize` متن دیگری است و نباید به‌جای مرجع صوت استفاده شود. کارت dataset مجوز CC-BY-SA-4.0 ذکر می‌کند و شرایط منبع CV و توزیع مجدد نیز باید بررسی شود. صوت آن هم در محیط قابل دریافت نبود.
- [FLEURS](https://huggingface.co/datasets/google/fleurs) قبلاً فقط یک فایل از آینهٔ GitHub در دسترس قرار داد؛ شناسهٔ گویندهٔ آن اثبات نشده است. [CV17 mirror](https://huggingface.co/datasets/fsicoli/common_voice_17_0/tree/8262c16bf297c87a9cd88c51997c4758ed7a8ba2/transcript/fa) دارای TSV و آرشیو test است، ولی محیط به صوت Hugging Face دسترسی ندارد. دربارهٔ CV، CC0 به‌تنهایی جای بررسی درخواست Mozilla برای عدم بازنشر و شرایط نسخهٔ رسمی را نمی‌گیرد. هیچ audio، transcript یا شناسهٔ منبع جدید در Git قرار نگرفت.

## کنترل‌های عملی Whisper روی میزبان Linux

همان دو فایل مدل quantized ONNX و `@xenova/transformers` نسخهٔ 2.17.2 استفاده شدند؛ SHA256های encoder و decoder در ابزار بررسی می‌شوند. این tiny ONNX، ggml q5 یا Groq نیست و Android سنجیده نشده است. ورودی همان WAVهای PCM16 mono 16k آزمون قبلی است. چهار کلیپ نخست manifest، شامل یک مورد تکراری که از نتایج قبلی شناسایی شده بود، برای **عیب‌یابی اکتشافی پس از مشاهدهٔ خروجی** انتخاب شدند؛ نتایج قابل تعمیم یا ارزیابی بی‌طرفانه نیستند.

- pipeline با `persian/transcribe` واقعاً `forced_decoder_ids=[[1,50300],[2,50359],[3,50363]]` می‌سازد؛ EOS برابر `50257` است. در حالت baseline، سه مورد EOS داشتند (۱۷، ۲۳ و ۱۹ token)، ولی مورد تکراری به سقف پیش‌فرض **۴۴۸ token بدون EOS** رسید؛ متن baseline هر چهار مورد دقیقاً با اجرای قبلی یکسان بود. سقف ۴۴۸ علت توقف این خروجی است، نه علت اولیهٔ انتخاب توکن‌های تکراری.
- `begin_suppress_tokens` شامل EOS است، ولی کد کتابخانه آن را فقط در یک موقعیت ابتدایی اعمال می‌کند، نه در تمام مراحل. در عوض کد پشتیبانی از `suppress_tokens` عمومی در همین نسخه کامنت شده است. اعمال آزمایشی لیست config پس از prompt، بدون suppress کردن EOS، در هر چهار مورد توکن و متن baseline را تغییر نداد؛ در این کنترل فرضیهٔ کمبود suppress عمومی توضیح‌دهندهٔ تکرار مشاهده‌شده نبود. این آزمایش اثبات برابری کامل با پیاده‌سازی Python Whisper نیست.
- `max_new_tokens=64` در مورد تکراری با ۶۵ token شامل token آغازین، بدون EOS متوقف شد؛ خطای واژهٔ آن از ۲۲۲/۱۰ به ۳۱/۱۰ رسید. **کوتاه‌کردن اجباری، تصحیح یا کشف علت ریشه‌ای نیست.**
- `no_repeat_ngram_size=3` برای مورد تکراری ۳۴ token با EOS و خطای واژه ۱۰/۱۰ داد؛ برای یکی از سه مورد دیگر هم خروجی عوض شد. این فقط کنترل آزمایشی است، نه تنظیم توصیه‌شده یا رفع تأییدشده؛ می‌تواند واژه‌های درست را حذف کند. کل چهار نمونه به‌طور مستقل شنیده نشده‌اند.
- نتیجهٔ قطعی محدود به این اجرا: generation در آن نمونه بدون EOS تا سقف ادامه یافت. دلیل امتیازدهی مدل به ادامهٔ تکراری، اثر quantization/export یا تفاوت runtime هنوز **نامعلوم** است. هش فایل‌های مدل با pointerهای منتشرشدهٔ Xenova تطبیق دارد، ولی این به‌تنهایی صحت ریاضی inference یا هم‌ارزی با دیگر runtimeها را اثبات نمی‌کند.

## ورودی و محاسبهٔ خطا

همهٔ ۳۷ منبع در fixture، 24kHz mono PCM16 بودند. مشتق‌ها با `scipy.signal.resample_poly(2,3)` ساخته و اصل دست‌نخورده نگه داشته شد؛ هر دو موتور همان مشتق هش‌شده را مصرف کردند. کنترل round-trip آزمایشی 16k→24k برای ۳۷ فایل تطابق طول مورد انتظار و همبستگی نمونه‌ای بین 0.94057 و 0.9999997 را نشان داد؛ بازنمونه‌برداری اتلافی است، پس این اعداد گواه کیفیت شنیداری یا علت نبودن خطا نیستند. processor مدل sampling rate برابر 16000 دارد و reader فقط PCM16 mono 16k می‌پذیرد.

`audit_host_scores.py` فاصلهٔ ویرایشی هر ۷۴ خروجی قبلی را با `rapidfuzz.distance.Levenshtein` مستقل تطبیق داد: اختلاف صفر. جمع Vosk برابر WER `74/265` و CER `55/1006`؛ ONNX برابر `1759/265` و `4870/1006`. normalization و مرجع در هر دو روش مشترک بود و مستقل اعتبارسنجی نشد؛ درج‌ها می‌توانند WER/CER را از ۱۰۰٪ بالاتر ببرند. گزارش جزئی، token IDs، manifest، متن و صف ۹ مورد بازشنوی در `local-cv37/` محلی و gitignored هستند.

## بازتولید و مراحل باقی‌مانده

برای بازتولید کنترل، فایل محلی `local-cv37/results/diagnostic-manifest.json` از چهار ردیف نخست manifest آماده‌شده انتخاب شد؛ هر ردیف دارای `id`, `wav`, `reference` است. سپس:

```sh
node audio-lab/ci/diagnose_whisper_onnx.mjs /PATH/TO/@xenova/transformers/src/transformers.js /PATH/TO/whisper-tiny audio-lab/ci/local-cv37/results/diagnostic-manifest.json audio-lab/ci/local-cv37/results/whisper-diagnostic.json
PYTHONPATH=/PATH/TO/RAPIDFUZZ python3 audio-lab/ci/audit_host_scores.py audio-lab/ci/local-cv37/results/sokhan-cv37-vosk-host.json audio-lab/ci/local-cv37/results/sokhan-cv37-whisper-onnx-host.json
```

مسیرها جایگزین محلی‌اند؛ دانلود مدل از اسکریپت غیرفعال است. `diagnose` متن و token IDs می‌نویسد، پس خروجی را منتشر نکنید. RAM و زمان ۱۶ اجرای تشخیصی معیار مقایسهٔ دو موتور نیستند؛ اندازه‌گیری‌های host قبلی در گزارش پیشین‌اند.

گام بعد: دریافت مجاز `kept.csv` با کنترل SHA و تطبیق دقیق output path/bytes، یا تهیهٔ محلی حداقل ۲۰ صوت و رونوشتِ ردیف‌متصل از Neyshekar v6 با ≥۵ شناسه؛ پیش از دیدن خروجی نمونه‌گیری را تثبیت و منبع و مجوز را ثبت کنید. سپس هر دو موتور را روی دقیقاً همان WAVها اجرا، با گروه‌بندی شناسه/طول، زمان، RTF، RAM و صف بازشنوی گزارش کنید. در صورت امکان مدل ONNX را با runtime مستقل و ورودی برابر مقایسه کنید. تا آن زمان شرط اصلی کامل نیست؛ هیچ موتور جدیدی در محصول ادغام نشده و صوت به Groq یا Google ارسال نشده است.
