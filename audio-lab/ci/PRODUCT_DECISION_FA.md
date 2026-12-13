# تصمیم مشروط موتورهای گفت‌وگوی فارسی ARVO

دامنه: بررسی محلی پس از `5ae6be0`، نه تأیید انتشار یا آزمون انسانی/گوشی. گزارش اندازه‌گیری و محدودیت روش در [PERSIAN_VALIDATION.md](PERSIAN_VALIDATION.md) و نتایج خام در `results/` است.

## تصمیم محصول، امروز

| بخش | تصمیم | شرط خروج از حالت مشروط |
|---|---|---|
| STT آنلاین | Groq موجود با `whisper-large-v3` و مسیرهای فعلی را حفظ کنید؛ استفادهٔ شبکه‌ای تابع تنظیم کاربر، حساب و سهمیه است. هیچ تماس تازه‌ای در این بررسی انجام نشد. | بازبینی حریم خصوصی، آزمایش واقعی و اندازه‌گیری مستقل؛ هیچ دقتی برای Groq از این آزمایش نتیجه نمی‌شود. |
| STT آفلاین | Vosk fa-0.42 نامزد **آزمایش** بعدی است، نه موتور فعال یا تأییدشده برای انتشار. | هویت فایل‌های inference نسبت به آرشیو معتبر، منشأ و مجوز، دادهٔ متنوع با مرجع شنیده‌شده، تست ARM64 و اندازه‌گیری عملی تأیید شوند. |
| Whisper آزمایشی | tiny q5 آزمایشگاه را صرفاً baseline نگه دارید، نه جایگزین اثبات‌شده؛ ONNX آزمایشی معادل آن نیست. | q5 با hash pinned و build pinned روی فایل‌های مشترک اجرا و ارزیابی شود. |
| TTS | Sherpa/Piper قبلی و مسیر فعلی را بدون حذف نگه دارید. tiny-ava را صرفاً نامزد بررسی قرار دهید؛ تبدیل اجباری به صدای Android پیشنهاد نمی‌شود. | شنیدن کورِ همان عبارات توسط فارسی‌زبانان، بررسی حقوق همهٔ اجزا و اجرا/حافظه/پایداری روی گوشی. |
| مکالمه | همان نشست foreground و half-duplex فعلی، STOP آشکار، بازشدن محدود میکروفون پس از پایان TTS. | barge-in خودکار فقط پس از ارزیابی AEC/echo و false trigger روی دستگاه، به‌صورت قابلیت اختیاری. |

تصمیم آفلاین نهایی هنوز مسدود است. مقایسهٔ میزبان، Vosk را روی شش نمونهٔ خوانده‌شدهٔ یک گوینده نسبت به **ONNX جداگانه** جلو انداخت (WER به‌ترتیب 10.29٪ و 701.47٪)، اما مراجع شنیده نشده‌اند، اندازهٔ نمونه ناچیز است، هم‌پوشانی آموزش نامعلوم است و ONNX همان q5 یا Groq نیست. این عددها به دادهٔ دیگر یا گوشی تعمیم‌پذیر نیستند. خطای ONNX شامل insertionهای تکراری فراوان است؛ علت فنی آن جدا نشده و نمی‌توان گفت q5 یا Groq همان مشکل را دارند. متن prompt ممکن است در سکوت تکرار شود؛ کد محصول برای echo دقیق prompt فیلتر دارد، نه تضمین حذف همهٔ hallucinationها.

## منشأ Vosk: شواهد تازه و خلأ باقی‌مانده

[Vosk رسمی](https://github.com/alphacep/vosk-space/blob/master/models.md) برای `vosk-model-small-fa-0.42`، Apache-2.0 و اندازهٔ اسمی 53M اعلام می‌کند؛ این برچسب به‌تنهایی هویت بایت‌های آینهٔ استفاده‌شده را اثبات نمی‌کند. فهرست checksum شخص ثالث [VocaHQ/vocalinux commit d69dbcf](https://github.com/VocaHQ/vocalinux/blob/d69dbcf6d7f4d9dc6d5fa3d0b4efe7b72705b6eb/src/vocalinux/utils/model_checksums.txt) و metadata دو آرشیو شخص ثالث [localstack](https://huggingface.co/localstack/vosk-models/blob/134b459c770227b318e258e933bca437c107b198/vosk-model-small-fa-0.42.zip) و [csukuangfj](https://huggingface.co/csukuangfj/vosk-models/blob/363b028257cfb5d80c41f2753c5fd762db82b395/asr/fa/vosk-model-small-fa-0.42.zip) همگی اندازهٔ 53,431,220 و SHA-256 `977cb5faa538f3a835ccfd35f5f6d8284b5c450b89c700b9bd4736b66536ad46` را اعلام می‌کنند. این‌ها ادعاهای منتشرشده‌اند، نه دانلود/هش‌گیری مستقل خود آرشیو در این محیط؛ استقلال زنجیرهٔ دریافتشان نیز اثبات نشده است.

هجده فایل محلی این بار دوباره با manifest و اندازه و SHA-256 کنترل شدند (۱۸ از ۱۸ مطابق). همان فایل‌ها قبلاً با blobهای [Parspeak pinned](https://github.com/omid3098/Parspeak/tree/188bdf502aab87852c89c1cff9eb4c82c1dd4234/models/vosk-model-small-fa-0.42) تطبیق داده شد، اما **ارتباط byte-to-byte با آن ZIP یا سرور رسمی هنوز اثبات نشده**. `verify_vosk_archive.py` در صورت بازیابی ZIP به‌صورت آفلاین hash آرشیو را کنترل و بدون استخراج، فایل‌های inference را با manifest همان ۱۸ فایل مقایسه می‌کند؛ فایل inference گمشده، متفاوت یا اضافه خطاست و README/test جدا گزارش می‌شود:

```sh
python3 audio-lab/ci/verify_vosk_archive.py /path/vosk-model-small-fa-0.42.zip
python3 -m unittest discover -s audio-lab/ci -p 'test_verify_vosk_archive.py' -v
```

این ابزار اثبات اصالت upstream نیست. در این محیط آرشیو در دسترس نبود و ابزار روی آرشیو واقعی اجرا نشده، تنها با fixtureها آزموده شده است. قبل از ادغام، آرشیو را از منبع رسمی قابل‌اعتماد بازیابی و مقایسه کنید، و منشأ/حقوق کل فایل‌ها را بررسی کنید. دادهٔ ۲۲تایی قبلی و یک corpus چندگویندهٔ دارای متن مرجع و مجوز روشن نیز در دسترس قرار نگرفت؛ هیچ نتیجهٔ چندگویندهٔ تازه‌ای ادعا نمی‌شود.

## بسته‌های شنیداری و هزینهٔ مدل

۱۲ WAV بستهٔ tiny-ava قبلی از نظر وجود، فرمت، hash و غیرسکوت‌بودن ماشینی بررسی شده‌اند، نه از نظر تطابق با متن، تلفظ یا کیفیت شنیداری. دارایی‌های مدل و G2P و lexicon مجموعاً 48,253,760 بایت، بدون runtime، برنامه و حافظهٔ Android؛ ONNX Runtime Android، اوج PSS و هزینهٔ کپی مدل روی گوشی اندازه‌گیری نشده‌اند. بسته: `.test-tmp/voice-evaluation/tiny-ava-fa-listening-v1.zip`.

برای کمک به مقایسه، یک نمونهٔ **متن ورودی یکسان** تولید شد: tiny-ava/Mana در میزبان، 24 kHz PCM16، مدت 12.228 ثانیه، SHA `27adc715154f98095b7977ca7c3b0feddf068065fea85627337d5e269ff98413`. متن از [sample.txt پین‌شدهٔ Piper ganji_adabi](https://github.com/rhasspy/piper-samples/blob/b178e4f14f31fe1a40ab1884b0253cd707e30e8f/samples/fa/fa_IR/ganji_adabi/medium/sample.txt) است و خود متن ناتمام پایان می‌یابد. نمونهٔ [speaker_0.mp3 upstream](https://github.com/rhasspy/piper-samples/blob/b178e4f14f31fe1a40ab1884b0253cd707e30e8f/samples/fa/fa_IR/ganji_adabi/medium/speaker_0.mp3) Git blob `dce4dac4729ba56620690b362247acf55f9eee1f` و SHA `8d1f752303aaf06245e0c725496091c310a62c285b21918e0bdfbbb0e1b47aad` دارد؛ به‌جای بازتوزیع، در بسته به آن لینک داده شده است. بستهٔ کمکی `.test-tmp/voice-evaluation/tiny-ava-piper-reference-listening.zip` و فرم امتیاز آن **خالی** است. هیچ‌یک شنیده نشده‌اند و تطابق محتوای صوت با متن ثابت نیست. نمونهٔ upstream جای اجرای Sherpa/Piper int8 واقعی ARVO را نمی‌گیرد: وزن، frontend، runtime و شرایط ضبط/پخش می‌توانند متفاوت باشند.

[کارت Piper](https://github.com/rhasspy/piper-samples/blob/b178e4f14f31fe1a40ab1884b0253cd707e30e8f/samples/fa/fa_IR/ganji_adabi/medium/MODEL_CARD) دادهٔ آموزشی را CC0 معرفی می‌کند، نه لزوماً تأیید حقوق همهٔ وزن‌های تبدیل‌شده و وابستگی‌ها. `scripts/fetch-tts-fa.mjs` نسخهٔ آرشیو int8 و AAR را hash-pin می‌کند، ولی هر دو asset در این محیط موجود نبودند؛ نمونهٔ upstream مجوز و هویت وزن آرشیو محصول را ثابت نمی‌کند. tiny-ava upstream برای وزن CC BY 4.0 همراه attribution، کد Apache-2.0 و G2P مجوز MIT اعلام می‌کند؛ منشأ داده و سایر وابستگی‌ها جداگانه بررسی شوند.

## Whisper q5 و بازیابی

مدل q5 آزمایشگاه، نه لزوماً STT محصول: [ggml-tiny-q5_1.bin در revision پین‌شده](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin)، 32,152,673 بایت، SHA-256 `818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7`. metadata رسمی مدل با hash موجود در workflow و آینهٔ release همخوان است، ولی خود باینری در این محیط با محدودیت شبکه بازیابی نشد؛ همان شش WAV با q5 اجرا نشده‌اند. `engine.cpp` آزمایشگاه برای هر درخواست `no_context=true`، ۲ thread و زبان انتخاب‌شده دارد؛ این ویژگی‌ها به‌تنهایی علت تکرار را ثابت نمی‌کنند. تاریخچهٔ ۲۲ نمونه نیز از artifact بازیابی نشد و نباید با شش نمونه مقایسه شود. مقایسهٔ معتبر بعدی: همان manifest/hash WAV، متن مرجع بازشنیده، نسخهٔ pinned whisper.cpp، fa/greedy و beam5، ثبت transcript کامل و متریک مشترک، سپس تحلیل insertion بدون کوتاه‌کردن خروجی.

## مسیر اجرایی مکالمه و barge-in

1. **اکنون:** نشست فقط با اقدام صریح در foreground، ضبط یک نوبت و endpoint با سکوت، ارسال به STT انتخابی، پردازش پاسخ و پخش TTS، سپس rearm محدود. قطع/لغو با `turn` یا شناسهٔ نسل و نادیده‌گرفتن نتایج دیررس؛ STOP باید ضبط و پخش و درخواست‌های قابل‌لغو را متوقف کند. درخواست ارسال‌شده را نمی‌توان پس گرفت. تنها یک مالک برای میکروفون و هر turn داشته باشید.
2. **آفلاین آینده:** واسط STT قابل‌تعویض و صریح، نصب مدل خارج Git با hash و منشأ معتبر، آزمون قبل از فعال‌سازی و fallback شفاف؛ از ارسال بی‌اطلاع صوت آفلاین به ابر خودداری شود. مجوز میکروفون، قطع شبکه، failure، توقف، چرخهٔ عمر و حفظ مسیر فعلی تست شوند.
3. **barge-in آینده:** هم‌زمانی capture/playback فقط با echo reference واقعی، AEC مناسب دستگاه و VAD با hysteresis؛ قابلیت `echoCancellation: ideal` صرفاً درخواست است نه مدرک AEC. در تشخیص گفتار واقعی، TTS فوراً قطع، خروجی‌ها با generation id باطل و ضبط گفتار جدید بدون از دست‌دادن ابتدا آغاز شود. اگر AEC مؤثر نبود، fallback به half-duplex یا قطع دستی و نه تشخیص خودکار. از خودگفتاری، نویز، هدست/اسپیکر، حجم‌های مختلف، پخش گفتار طولانی و false cut آزمون گرفته شود.
4. **گیت انتشار:** حداقل ۲۰ نوبت واقعی روی Redmi/ARM64، مجوز و رفت‌وبرگشت foreground/background، ۱۰۰ درخواست JNI و cancel واقعی و تداوم inference، PSS، گرما و پایداری؛ ثبت خطاهای سکوت، تکرار، نام/عدد، تأخیر first audio و نرخ قطع اشتباه. mock و emulator جای گوشی را نمی‌گیرند. Wake Word یا شنود پس‌زمینه در این تصمیم اضافه نمی‌شود.

هنوز اجرای واقعی Redmi، آزمون شنیداری فارسی، مقایسهٔ مستقیم runtimeهای TTS، ۲۲ نمونهٔ مشترک، q5 و تأیید منشأ Vosk انجام نشده‌اند. ابزارهای محلی و بررسی کد جای این گیت‌ها را نمی‌گیرند.
