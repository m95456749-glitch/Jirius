# بررسی دسترسی چندگوینده و حساسیت Whisper — ناقص

## خلاصه و معیار پذیرش

این مرحله از commit `e4eb90b` ادامه یافت. **هنوز ۰ فایل محلی با شناسهٔ گویندهٔ قابل‌اثبات برای ارزیابی حاضر داریم**؛ ۳۷ فایل CV37 و متن fixture آنها موجود و روی هر دو موتور اجرا شده‌اند، اما اتصال هیچ‌کدام به شناسهٔ گوینده تأیید نشده است. بازشنوی مستقل همهٔ رونوشت‌ها نیز انجام نشده است. بنابراین شرط ≥۲۰ فایل از ≥۵ شناسه **برآورده نشده** و هیچ نتیجهٔ تفکیکی گوینده گزارش نمی‌شود. برآورد مدیریتی پیشرفت این مرحله **۷۰٪** است، نه سنجهٔ اندازه‌گیری‌شده یا درصد تحقق معیار.

## موجودی و دسترسی

- جست‌وجوی فایل‌های مخزن، `/tmp` و cache خانگی: همان ۳۷ فایل CV37، یک نمونهٔ FLEURS، صوت‌های تک‌گویندهٔ Mana و مدل‌ها/نتایج میزبان یافت شد؛ مجموعهٔ SIB-FLEURS، `kept.csv`، parquet Neyshekar یا متادیتای رابط گویندهٔ CV37 یافت نشد. `/tmp` موقت و متکی به جلسه است. fixture Sokhan اصلی transcript دارد ولی speaker ندارد؛ رونوشت بعضی موارد upstream بازبینی/اصلاح شده و الزاماً متن دست‌نخوردهٔ اولیهٔ CV نیست.
- فهرست artifactهای موجود GitHub Actions از طریق API خوانده شد، بدون اجرای CI. artifactهای Neyshekar با نام `audio-lab-neyshekar-host` موجودند، از جمله `16653546255`؛ این فقط فهرست metadata است و محتوای آن در این نوبت بازیابی و تأیید نشد. تلاش قبلی برای دریافت blob از sandbox با TLS EOF شکست خورده بود و بدون تغییر تکرار نشد. موجودبودن نام artifact اثبات دسترسی به صوت یا شناسه در محتوا نیست.
- صفحات عمومی و متادیتا از مسیر خواندن صفحات قابل مشاهده‌اند؛ این مسیر binary صوت را به محیط محاسباتی تحویل نمی‌دهد. محدودیت شبکهٔ sandbox برای Hugging Face، datasets-server، MDC و Zenodo پیش‌تر TLS EOF بوده و بدون تغییر/غیرفعال‌کردن TLS تکرار نشده است. هیچ proxy نامعتبر یا دورزدن کنترل امنیتی استفاده نشد.
- در [SIB-FLEURS](https://huggingface.co/datasets/WueNLP/sib-fleurs) پاسخ ده ردیف نخست فارسی، آرایه‌های صوت/نام/شناسه/متن را نشان داد و فقط شناسه‌های ۱، ۲ و ۳ در این بخش دیده شدند؛ test در viewer خطای سقف scan داد. فایل‌های این مجموعه دریافت نشدند، بنابراین بررسی تمام ردیف‌های فارسی ممکن نبود. نسخهٔ اصلی FLEURS و نسخهٔ SIB با حدس به هم وصل نشده‌اند. مجوز کارت مشتق CC BY-SA 4.0 و مجوز FLEURS اصلی CC BY 4.0 است؛ شرایط همهٔ مؤلفه‌ها پیش از بازنشر باید بررسی شوند.
- [ParsiGoo](https://arxiv.org/pdf/2409.07259) بررسی شد؛ مقالهٔ ManaTTS به منشأ نامشخص و مصنوعی بودن پنج صدای آن اشاره می‌کند. این ادعا جایستی‌آزمایی مستقل نیست، اما برای معیار پنج گویندهٔ واقعی شاهد کافی وجود ندارد؛ از آن استفاده نشد. مجوز کد یک repository لزوماً مجوز صوت آن نیست.

## دقیقاً چه چیزی از کاربر لازم است؟

**مسیر پیشنهادی: فقط یک فایل parquet**، نه کل corpus و نه مدل بزرگ. روی رایانه‌ای با اتصال معتبر عادی، فایل زیر را از انتشار CC0 Neyshekar دریافت و به همین گفتگو به‌صورت فایل پیوست کنید (یا در مسیر نادیده‌گرفته‌شدهٔ محلی `audio-lab/ci/local-cv37/incoming/` قرار دهید):

- [دریافت `test-00000-of-00004.parquet` از revision ثابت `4e3db589fd62b4b7a71e3570ba0b18a49368afeb`](https://huggingface.co/datasets/sananazari/Neyshekar/resolve/4e3db589fd62b4b7a71e3570ba0b18a49368afeb/data/test-00000-of-00004.parquet?download=true)
- اندازهٔ دقیق **111652026 bytes**؛ SHA-256 مورد انتظار: `17e367fb26aee6ab676abff20e28d9d449173e31ea4625eb45c371729c040945`؛ [pointer انتشار](https://huggingface.co/datasets/sananazari/Neyshekar/raw/4e3db589fd62b4b7a71e3570ba0b18a49368afeb/data/test-00000-of-00004.parquet). پس از دریافت خودمان hash، schema و صوت را کنترل می‌کنیم.
- [پیش‌نمایش همین shard](https://huggingface.co/datasets/sananazari/Neyshekar/blob/4e3db589fd62b4b7a71e3570ba0b18a49368afeb/data/test-00000-of-00004.parquet) بیش از ۲۰ ردیف و بیش از پنج مقدار `speaker_id` با `id`، `text` و `audio` نشان می‌دهد، ولی صوت آن در sandbox **دریافت یا تأیید نشده**. فایل لازم هنوز فراهم نشده و هیچ ادعای ارزیابی چندگوینده از این مشاهده نتیجه نمی‌شود. انتشار Neyshekar دارای شناسهٔ contributor است؛ به دنبال هویت اشخاص نمی‌رویم. بازشنوی انسانی تطابق مرجع/صوت همچنان لازم است.
- پس از تحویل: اول hash و ساختار و پیوند ردیفی بررسی می‌شود. برای جلوگیری از انتخاب بر اساس خروجی مدل، **پنج شناسهٔ نخست متمایز به ترتیب ردیف و چهار ردیف نخست هر شناسه** انتخاب شوند، مشروط به وجود چهار صوت معتبر و مرجع غیرخالی؛ موارد ناقص و هر کنارگذاری با علت گزارش شوند و در صورت ناکافی بودن، شناسهٔ بعدی به همان ترتیب بررسی شود. شناسه‌ها/ترتیب و دلایل قبل از inference ذخیره شوند. برخی ردیف‌ها ممکن است در آزمایش‌های تاریخی ظاهر شده باشند؛ نمونه مستقل و تصادفی ادعا نمی‌شود. اصل صوت و متن حفظ و هر تبدیل، hash و منشأ جدا ثبت می‌شود.

**جایگزین:** حداقل ۲۰ صوت مجاز از ≥۵ شناسهٔ ناشناس منبع، همراه فایل UTF-8 CSV/JSON که برای *هر صوت* نام فایل اصلی، `source_id`، `speaker_id`، متن مرجع اصلی، dataset/revision/split و مجوز یا لینک شرایط را از همان انتشار متصل کند. فایل‌ها و metadata باید از یک نسخه و با مجوز استفاده در ارزیابی باشند؛ شناسهٔ حدسی یا نام فرد لازم نیست. برای بازاستفاده از CV37 به جای corpus جدید، `reports/kept.csv` با hash مندرج در گزارش پیشین **به‌علاوهٔ WAVهای آینه متناظر با ردیف‌های آن** لازم است؛ CSV تنها برای ۲۵ فایل تغییرنام‌یافته کافی نیست. ابزار `match_cv26_kept.py` اتصال را صرفاً با bytes دقیق و schema قابل‌تأیید می‌پذیرد. هیچ دادهٔ خام بدون بررسی مجوز به Git وارد نمی‌شود.

## نتایج موجود دو موتور — صرفاً Linux میزبان

روی همان ۳۷ مشتق 16kHz mono PCM16 از فایل‌های CV37، Vosk مدل fa-0.42 آینه‌ای: WER `74/265 = 27.92%`، CER `55/1006 = 5.47%`، decode `18.396s`، RTF `0.1086`، peak RSS `268256 KiB`. Whisper tiny quantized ONNX: WER `1759/265 = 663.77%`، CER `4870/1006 = 484.10%`، decode `126.541s`، RTF `0.7470`، peak RSS `1225132 KiB`. اینها اجرای ترتیبی واحد و نه تست Redmi/Android هستند؛ مدل Vosk آینه با ZIP رسمی اثباتاً یکسان نیست. نرخ خطای بالای ۱۰۰٪ به‌علت insertion ممکن است. normalization و reference مشترک‌اند و اسکورها جای بازشنوی را نمی‌گیرند؛ صف بازبینی Whisper شامل ۹ مورد است. جزئیات و محدودیت گروه مدت در `CV37_HOST_EVALUATION_FA.md` است. هیچ نتیجهٔ matched جدیدی برای ۵ گوینده وجود ندارد.

## آزمایش کنترل‌شدهٔ حساسیت Whisper

چهار فایل اکتشافی از پیش، شامل مورد تکراری، و همان tensorهای JS `[1,80,3000]` استفاده شدند. نه صوت اصلی و نه متن دستکاری نشد. برای هر عنصر tensor دو نسخهٔ صرفاً آزمایشی با `np.nextafter` به سمت مثبت و منفی ساخته شد؛ همهٔ ۲۴۰٬۰۰۰ مقدار یک گام float32 جابه‌جا شدند، بیشینهٔ |Δ| هر نمونه `1.1920929e-7` بود. تغییر مصنوعی ویژگی به معنی تغییر واقعی یا قابل شنیدن در waveform نیست.

برای **هر دوازده ترکیب** چهار نمونه × سه وضعیت، همان bytes tensor هش‌شده به transformers.js 2.17.2 / ORT Node 1.14.0 و حلقهٔ greedy مستقل Python ORT 1.20.1 داده شد؛ هر دو runtime همهٔ token IDها را دقیقاً یکسان تولید کردند. prompt فارسی/transcribe/no-timestamps، EOS `50257` و سقف ۴۴۸ یکسان بود:

| نمونه | tensor اصلی: تعداد/EOS | +۱ ULP | −۱ ULP |
|---|---:|---:|---:|
| 00007121 | 17 / بله | 17 / بله | 17 / بله |
| 00003825 | 448 / خیر | 448 / خیر | 448 / خیر |
| 00007969 | 23 / بله | 448 / خیر | 23 / بله |
| 00016707 | 19 / بله | 19 / بله | 19 / بله |

در نمونهٔ 00007969 تغییر مثبت از index 5 توکن‌ها را عوض کرد؛ انتها دنبالهٔ تکراری `1975,2407` است. خروجی‌های دیگر در هر جهت با اصل token-by-token یکسان بودند. در حالت اصلی هر چهار با baseline pipeline قبلی دقیقاً تطبیق داشتند. این کنترل تأیید می‌کند که حساسیت مشاهده‌شده به دو frontend متفاوت محدود نیست، اما انتخاب نمونه پس از مشاهده و بسیار کوچک است.

برای تفکیک encoder، Python ORT با همان graph و CPU تک‌thread اجرا شد. برای نمونهٔ 00007969، همین +۱ ULP در ورودی به اختلاف خروجی encoder با بیشینهٔ `4.6047659`، میانگین مطلق `0.0613229` و تغییر هر ۵۷۶٬۰۰۰ مقدار منجر شد؛ برای سه نمونهٔ دیگر خروجی encoder در این جهت دقیقاً برابر بود. نمودار ONNX، با شمارش بازگشتی `onnx==1.17.0`، در encoder شامل ۱۸ `DynamicQuantizeLinear`، ۲ `ConvInteger` و ۲۴ `MatMulInteger` و در decoder شامل ۴۹ `DynamicQuantizeLinear` و ۷۲ `MatMulInteger` است. quantization دینامیک یک فرضیهٔ قابل‌بررسی است؛ این شمارش **محل علت یا باگ را اثبات نمی‌کند**.

کنترل دیگر: با همان Python ORT، داده و مدل، فقط graph optimization به `ORT_DISABLE_ALL` تغییر یافت. روی tensor اصلی، تعداد/EOS چهار نمونه به‌ترتیب `17/بله`، `41/بله`، `448/خیر`، `448/خیر` شد؛ سه توالی از چهار مورد با تنظیم پیش‌فرض فرق داشتند. خروجی encoder اصل با optimization روشن/خاموش در هر چهار مورد فرق داشت؛ برای 00007969 بیشینهٔ اختلاف `3.1762609` و میانگین مطلق `0.0632829` بود. بنابراین نتیجهٔ قبلیِ برابری runtime فقط برای تنظیم پیش‌فرض و ورودی یکسان معتبر است؛ تنظیم اجرای graph بر نتایج این مدل/محیط اثر دارد. غیرفعال‌سازی optimization راه‌حل تأییدشده نیست و در دو نمونه به عدم EOS منجر شد. مشخص نیست کدام خروجی به مرجع عددی float نزدیک‌تر است یا تفاوت ناشی از کدام kernel/quantization/export است.

کنترل‌های پیشین decoding: در مورد تکراری، cap64 خروجی را بدون EOS قطع کرد؛ no-repeat-3 به EOS رسید ولی خروجی نمونه‌ای دیگر را هم تغییر داد. اعمال suppress-config بعد از prompt در چهار نمونه تأثیری بر توکن‌ها نداشت. frontend مستقل NumPy نیز بر همان چهار صوت با بیشینهٔ اختلاف `1.1920929e-7` یک مورد دیگر را به تکرار رسانده بود؛ الگوریتم و مدل مشترک بودند. هیچ‌کدام رفع مشکل یا اثبات درستی transcript نیست. هنوز برای تفکیک نهایی مدل quantized، export و runtime باید با وزن/graph float مرجع متناظر و تنظیمات همسان مقایسه کرد؛ چنین مدلی در محیط موجود نبود و دانلود حجیم انجام نشد.

### بازتولید محلی

سه اسکریپت `perturb_whisper_features.py`، `whisper_js_feature_decode.mjs` و `whisper_encoder_sensitivity.py` و گزینهٔ `--disable-optimization` در `whisper_ort_crosscheck.py` افزوده شده‌اند؛ فایل‌ها و جزئیات tokenها در `local-cv37/` و نادیده‌گرفته‌شده باقی می‌مانند. ابتدا طبق گزارش قبلی `features/` و `whisper-diagnostic.json` را با مدل و وابستگی‌های محلی بسازید، سپس:

```sh
PYTHONPATH=/PATH/TO/NUMPY python3 audio-lab/ci/perturb_whisper_features.py audio-lab/ci/local-cv37/features audio-lab/ci/local-cv37/features-up up
PYTHONPATH=/PATH/TO/NUMPY python3 audio-lab/ci/perturb_whisper_features.py audio-lab/ci/local-cv37/features audio-lab/ci/local-cv37/features-down down
# برای هر MODE از original/up/down: DIR به‌ترتیب features/features-up/features-down است.
node audio-lab/ci/whisper_js_feature_decode.mjs /PATH/TO/@xenova/transformers/src/transformers.js /PATH/TO/whisper-tiny audio-lab/ci/local-cv37/DIR audio-lab/ci/local-cv37/results/js-MODE.json
PYTHONPATH=/PATH/TO/ORT_AND_NUMPY python3 audio-lab/ci/whisper_ort_crosscheck.py /PATH/TO/whisper-tiny audio-lab/ci/local-cv37/DIR audio-lab/ci/local-cv37/results/js-MODE.json audio-lab/ci/local-cv37/results/ort-MODE.json
# برای مقایسهٔ optimization همین دستور را با --disable-optimization و نام خروجی دیگر اجرا کنید.
PYTHONPATH=/PATH/TO/ORT_AND_NUMPY python3 audio-lab/ci/whisper_encoder_sensitivity.py /PATH/TO/whisper-tiny audio-lab/ci/local-cv37/features audio-lab/ci/local-cv37/features-up audio-lab/ci/local-cv37/results/encoder-sensitivity.json
```

`DIR` و `MODE` در مثال باید واقعاً جایگزین شوند؛ داده، reference، توکن و tensor حساس‌اند. نسخه‌های استفاده‌شده numpy 1.26.4، ORT Python 1.20.1 و Node ORT 1.14.0 بودند. هیچ APK، CI جدید، تغییر موتور محصول یا ارسال صوت به Groq/Google انجام نشد.

## بررسی کد و تحویل

در این نوبت ۳۷ unittest محلی موفق بود؛ `node --check` برای decoder جدید، `py_compile` اسکریپت‌های Python و `git diff --check` نیز موفق بودند. خروجی‌های عددی و توکن‌ها تحت `audio-lab/ci/local-cv37/results/` نگهداری شدند و در Git نیستند. commit شامل این گزارش و ابزارها را می‌توان با `git log -1` دید؛ وضعیت تکمیل وابسته به دریافت فایل فوق و ارزیابی بعدی است.
