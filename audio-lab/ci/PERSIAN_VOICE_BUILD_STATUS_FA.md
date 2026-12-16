# وضعیت آزمایشی مکالمهٔ فارسی Android

این سند گزارش ساخت و آزمون است، نه گواهی سازگاری گوشی یا انتشار APK.

## مسیر و محدودیت‌ها

- STT آزمایشی: `vosk-browser@0.0.8` و مدل فارسی small-fa-0.42، تنها در نشست مکالمهٔ foreground با `VITE_VOSK_OFFLINE=1`. خطای این مسیر به STT ابری fallback نمی‌کند. متن تشخیص‌داده‌شده برای پاسخ به ارائه‌دهندهٔ انتخاب‌شده فرستاده می‌شود. مسیرهای عادی tap-to-talk و wake همچنان جداگانه و ابری‌اند.
- فایل‌های مدل از یک آینه به دست آمده‌اند و با manifest همان آینه مقایسه شده‌اند؛ تطابق آنها با آرشیو رسمی و حقوق بازنشر هنوز تأیید نشده است. tar مدل در Git نیست؛ راهنمای آماده‌سازی در `jarvis-studio-gui/VOSK_VOICE_TRIAL.md` است.
- TTS: صدای embedded مبتنی بر Sherpa/Piper Ganji Adabi اگر runtime و مدل لازم تهیه و بسته‌بندی شوند، و در غیر این صورت صدای سیستم Android؛ وجود و کیفیت صدای فارسی روی گوشی ثابت نشده است. نبود صدا و خطای پخش باید به کاربر اعلام شود. ترجیح tiny-ava/Mana هنوز runtime تأییدشدهٔ Android ندارد.
- نه runtime و مدل embedded TTS تهیه شده‌اند، نه ساخت Rust/Kotlin Android یا آزمون نصب انجام شده است. این کد نسخهٔ تأییدشده یا APK قابل تحویل نیست.

## نتایج محلی

- در `jarvis-studio-gui`: `npm run typecheck` موفق؛ دو suite `useVoice.test.jsx` و `webspeech.test.ts` با پیکربندی `vitest.speech.config.mjs`، مجموعاً ۳۳ آزمون موفق. اینها از test double استفاده می‌کنند، نه ارائه‌دهنده یا Android واقعی.
- تست lifecycle کد Kotlin با JDK 17، کامپایلر Kotlin 2.5.0 و test doubles موفق؛ دستگاه یا Android SDK واقعی نبوده است.
- Vosk در Chromium میزبان با WAV واقعی متن فارسی تولید کرد؛ عملکرد WebView اندروید یا کیفیت مکالمه روی Redmi از این آزمایش قابل استنتاج نیست.
- اجرای `VITE_VOSK_OFFLINE=1 npm run build` در `jarvis-studio-gui` پیش از تبدیل ماژول‌ها متوقف شد: `[jirius-core] spawnSync cargo ENOENT`. اجرای `npx --offline tauri android build --debug --apk --target aarch64 --config src-tauri/tauri.vosk.conf.json` نیز در `cargo metadata` به علت نبود cargo متوقف شد. هیچ APK یا لاگ ساخت Android موفق وجود ندارد.
- در محیط حاضر cargo، Android SDK/NDK، adb، دستگاه متصل و KVM در دسترس نبودند. دارایی‌های لازم TTS و آرشیو رسمی Vosk از مسیرهای امتحان‌شده با خطای TLS دریافت نشدند؛ صحت TLS دور زده نشده است. اجرای قبلی GitHub Actions پیش از شروع job با خطای billing/spending limit متوقف شده بود. CI جدید اجرا نشده است.

## گام‌های باقی‌مانده برای پذیرش

محیط Android/Rust معتبر و وابستگی‌های دارای مجوز و قابل تأیید لازم است؛ سپس ساخت APK و ثبت خروجی ساخت، نسخه، package ID، امضای APK و checksum. قبل از نصب، package ID، نسخه و certificate برنامهٔ نصب‌شده روی گوشی بررسی شود و برنامهٔ ناسازگار overwrite یا حذف نشود. پس از نصب سازگار، مجوز میکروفن، تشخیص فارسی، هر دو provider موجود، پخش شنیداری و حداقل پنج نوبت واقعی روی Redmi 13X باید آزموده و جداگانه ثبت شوند. هیچ‌یک از این پذیرش‌های دستگاهی هنوز انجام نشده‌اند.
