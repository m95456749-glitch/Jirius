# بازرسی جراحی پیش از دانلود — Xiaomi Redmi 13X (Android 14 / HyperOS، API 34)

تاریخ: ۱۶ دسامبر ۲۰۲۶ — شاخه: `arena/a463bbe1-jirius` — نقطهٔ مبنا: `c554ec4` (main)، HEAD در شروع بازرسی: `041915d`

> این سند فقط **بازرسی کد و منابع نسخه‌پین‌شده** است. هیچ ادعایی دربارهٔ رفتار روی دستگاه واقعی
> (Redmi 13X) در آن نیست: نه logcat، نه `dumpsys`، نه اندازه‌گیری تأخیر واقعی در دسترس نبود و
> کامپایلر Rust/Kotlin هم در این محیط نصب نیست (CI کامپایل می‌کند). هر موردی که به تأیید دستگاه
> نیاز دارد، به `docs/TESTS-NEEDED.md` اضافه شده است.

## ۰. خلاصهٔ شش بررسی

| # | موضوع | حکم | تغییر کد |
|---|-------|-----|-----------|
| ۱ | بیدارباش / `janam` / زنجیرهٔ native STT / سرِ زنده‌بودن فرایند پس از swipe | ۱.۱ محدودیت واقعی روی نسخه‌های پین‌شده؛ ۱.۲ سالم | خیر |
| ۲ | WebView مرده پس از swipe و اینکه چه کسی Groq + TTS را اجرا می‌کند | محدودیت معماری روی pin؛ **توصیه** + پیش‌نیازها | خیر (توصیه) |
| ۳ | consent / مجوز ورودی صوتی / پیام‌ها | سالم؛ یک نقص **ظاهری** در متن پیام | بله (`cloudAudioConsent.ts`) |
| ۴ | تأخیر (latency) و کیفیت پاسخ فارسی | مکانیزم‌ها از روی کد سالم؛ **تأخیر واقعی اندازه‌گیری نشده** | خیر |
| ۵ | TTS: مسیر System TTS حذف شده، پاسخ انگلیسی/خطای موتورِ داخلی | **یک نقص واقعی که رفع شد** | بله (`PhonePlugin.kt`) |
| ۶ | بسته‌بندی: نسخه، امضا، cleartext، R8، CI | سالم و fail-closed | خیر |

---

## ۱. بیدارباش، «جانم»، زنجیرهٔ native STT و بقای فرایند

### ۱.۱ آنچه از روی کد و کرات‌های پین‌شده اثبات می‌شود

- **زنجیرهٔ بدون لمس سالم است.** در `WakeWordService.kt` پس از تشخیص: `chime.play(announce)`
  (همان `janam.wav` محلی؛ `WakeAcknowledgement`) و در `announce` به ترتیب
  `handoffPending = true` → `publishWakeEntry()` → `AssistInbox.surfaceForWake()` →
  `startWakeNativeSpeech(seq)` → `onDetected?.invoke()`. اگر فایل جانم موجود نباشد
  `if (chime == null) announce(false)` زنجیره را ادامه می‌دهد و پیام
  «Local janam unavailable; handoff continues without synthetic fallback» ثبت می‌شود
  (خط ~۵۷۳). `WakeWordService.kt` هیچ `TextToSpeech`/`.speak(` ندارد (تست‌های contract هم همین را قفل کرده‌اند).
- **قبل از janam، `acquireDetectionPower()`** (wake lock با سقف `acquire(10_000L)`) و **قبل از
  شروع recognizer، `acquireNativeSpeechPower()`** (هم `10_000L`) گرفته می‌شود؛ هر دو
  reference-counted=false و کوتاه‌مدت. `WakeAudioFocus` با
  `AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE` و `USAGE_ASSISTANT` گرفته می‌شود.
- **پلیس native STT** (`WakeNativeSpeechPolicy.kt`): فقط `provider == "android"` +
  `consent == "audio-transcription-v1"` + مجوز `RECORD_AUDIO` + `SpeechRecognizer.isRecognitionAvailable`.
  تست‌های JVM (`WakeNativeSpeechPolicyTest`) همین حالت‌ها را پوشش می‌دهند.
- **دروازهٔ صفحه:** `startWakeNativeSpeech` اگر `power.isInteractive != true` یا
  `keyguard.isKeyguardLocked == true` باشد **برنمی‌گردد** (return). این عمدی است: صفحهٔ قفل به
  «تحویل تدریجی» (poll → JS در resume) می‌افتد. `MainActivity.kt` هرگز keyguard امن را باز نمی‌کند
  (`setShowWhenLocked(true)`/`setTurnScreenOn(true)` + `FLAG_SECURE`، بدون `requestDismissKeyguard`).
  این رفتار با BAL اندروید ۱۴ سازگار است: چون پنجرهٔ قابل‌مشاهده وجود ندارد، سیستم می‌تواند
  `startActivity` پس‌زمینه را رد کند؛ کد آن را ادعا نمی‌کند و شکست را خفه می‌کند.
- **بقای فرایند پس از swipe:** `WakeWordService` در manifest با
  `foregroundServiceType="microphone"`، `exported="false"`، `stopWithTask="false"` ثبت شده؛
  `startForegroundCompat()` (نوع microphone روی API 29+); `onStartCommand` در حالت سالم
  `START_STICKY` برمی‌گرداند (`if (manager != null) START_STICKY`), و در
  `onTaskRemoved` سرویس را نمی‌کشد و فقط در صورت `manager == null` بازیابی محدود (۵ تلاش،
  backoff 1/2/4/8/16 ثانیه) زمان‌بندی می‌کند. در سمت Rust، `ExitRequested { code: None }`
  `api.prevent_exit()` می‌کند تا کشته‌شدن Activity باعث `std::process::exit` نشود
  (`src-tauri/src/lib.rs:403-407`).

### ۱.۲ محدودیتی که روی نسخه‌های پین‌شده **قابل رفع نیست** (پذیرش به‌عنوان باقیمانده)

پس از اینکه Activity با swipe نابود شد و فرایند به‌لطف FGS زنده ماند، **راه‌اندازی مجدد
Activity در همان فرایند یک WebView سالم نمی‌دهد**. این همان باگ بالادستی
`tauri-apps/tauri#15671` است و با نسخه‌های پین‌شدهٔ این مخزن (`tauri 2.10.3`, `tao 0.34.8`,
`wry 0.54.4`) بدتر هم هست:

- `tao::platform_impl::android::ndk_glue::create` روی هر `_start_app` یک بار دیگر صدا زده می‌شود.
  هرچند `destroy()` در نابودی قبلی `ndk_context::release_android_context()` و
  `WINDOW_MANAGER.take()` را انجام می‌دهد (پس assert `ndk_context` از نوعی که قبلاً تصور می‌شد
  رخ نمی‌دهد)، **حالت‌های استاتیک مشترک** باقی می‌مانند: `PIPE` (`Lazy<[OwnedFd;2]>`)،
  `LOOPER: Lazy<Mutex<Option<ForeignLooper>>>`، `INPUT_QUEUE::Lazy<RwLock<Option<...>>>`,
  `PACKAGE: OnceCell`, `CONFIG: Lazy`. در `tao 0.35.3` این‌ها به `CONTEXTS: BTreeMap` چند-Activity
  و `Event::ActivityRequested` منتقل شده‌اند — یعنی همان اصلاح بالادستی که در pin ما نیست.
- در `tao 0.34.8` `EventLoop::new` روی thread اصلی `ThreadLooper::for_thread().unwrap()` را
  می‌گیرد و `run()` در پایان `std::process::exit(exit_code)` است. ترد `create` دوباره
  `thread::spawn` می‌کند و `main()` را دوباره اجرا می‌کند؛ اما `tauri::async_runtime::RUNTIME`
  یک `OnceLock` است و `set()` دوباره panic می‌کند (`async_runtime.rs:248-253، "runtime already initialized"`),
  و در پروفایل release کل crate با `panic = "abort"` کامپایل شده (`Cargo.toml:53-55`).
- حتی پیش از آن، `WryActivity.onCreate` دارای `savedInstanceState`/extras نیست و روی
  relaunch هیچ WebView برای Activity جدید نمی‌سازد (ریشهٔ همان issue؛ در 2.13 با
  `RunEvent::ActivityRequested` و بازسازی پنجره وقتی `webview_windows().is_empty()` رفع شده).

**نتیجه:** روی pinهای فعلی، پس از swipe از Recents، **بازکردن دوبارهٔ اپ از لانچر می‌تواند صفحهٔ
سفید/خالی بدهد تا وقتی فرایند کشته شود**. تنها راه اثبات‌شدهٔ رفع، ارتقای هم‌زمان
`tao 0.35.3+` (و `tauri 2.13+` برای رویداد `ActivityRequested`/بازسازی پنجره) است؛ این کار
خارج از دامنهٔ «hotfix جراحی» و پهن‌دامنه است (وابستگی چند-کراته، APIهای تغییر‌یافته، نیاز به
کامپایل کامل Rust/Android در CI). **به‌عنوان باقیمانده در گزارش ثبت می‌شود و در این پچ دست
نخورده می‌ماند.** نکتهٔ عملی برای تست: پس از swipe، اگر اپ سفید ماند، `adb shell am force-stop` نه
(سرویس دسترس‌پذیری را غیرفعال می‌کند) — از `am start`/کشتن دستی فرایند در build دیباگ استفاده شود.

---

## ۲. WebView مرده پس از swipe و اینکه چه کسی Groq + TTS را اجرا می‌کند؟

### واقعیت معماری روی نسخه‌های پین‌شده

- **Groq (LLM) و Edge TTS (Dilara) هر دو در WebView/JS اجرا می‌شوند، نه در Kotlin.**
  لایهٔ native هیچ فراخوانی LLM خودش را ندارد؛ تنها استثنا `NativeOperator.kt` است که
  «شکل‌دهندهٔ بدنهٔ درخواست» برای یک `RouteSpec` است که TS آن را می‌سازد (`provider، model، url، headers`)
  و مخصوص `phone_task` طولانی است، نه پاسخ‌های گفت‌وگو. Edge TTS نیز native است اما فقط از طریق
  `speak(engine=edge)` / `edge_speech_stream` که JS صدا می‌زند.
- **پس از swipe:** Activity/WebView در حال نابودی است؛ WebView مخفی حدود ~۶۰ ثانیه پس از رفتن به
  پس‌زمینه توسط اندروید pause می‌شود (`docs/STATUS.md`). سرویس `WakeWordService` زنده می‌ماند و
  سرویس میکروفون را نگه می‌دارد، اما **پاسخی تولید نمی‌کند**. زنجیرهٔ native فقط
  `SpeechRecognizer` را اجرا می‌کند و متن/partial را در `poll_wake_word` و `wake-entry` می‌گذارد
  (`WakeWordService.kt:453-500`، `PhonePlugin.kt:1564-1592`). JS (`wakeword.ts`) اگر WebView هنوز
  زنده باشد poll می‌کند و `onNativeWake` را صدا می‌زند؛ اگر WebView مرده باشد کسی آن متن را
  نمی‌خواند و Groq/TTS اجرا نمی‌شود.
- **حالت واقعی «پس از swipe»** به دو شاخه می‌شکند:
  1. **سرویس بدون Activity (فرایند زنده، WebView هنوز در حافظه تا ~۶۰ ثانیه):** زنجیرهٔ
     janam→STT native اجرا می‌شود و متن در handoff باقی می‌ماند (تا ۴۵ ثانیه lease در
     `captureLeaseTimeout`، `WakeWordService.kt:276-293`). اگر Activity/WebView در آن پنجره
     دوباره بالا بیاید، `poll_wake_word` متن را تحویل می‌دهد. اما بالا آمدن Activity در همان
     فرایند همان مشکل بند ۱.۲ (صفحهٔ سفید) را دارد.
  2. **فرایند کشته‌شده (OEM/HyperOS eviction):** سرویس با `START_STICKY` دوباره راه می‌افتد ولی
     هیچ handoff نجات‌یافته‌ای نیست (حافظهٔ process-local).

### توصیه (تصمیم پیشنهادی برای Check 2)

سه گزینه، به ترتیب اولویت:

1. **توصیهٔ اصلی — پذیرش «صفحهٔ سفید پس از swipe» + راهنمای کاربر، تا ارتقای pin:**
   چون رفع واقعی نیازمند `tao ≥ 0.35.3` و `tauri ≥ 2.13` است، در این شاخه **هیچ کد جراحی‌ای**
   برای relaunch اضافه نکنیم. در عوض:
   - در `docs/STATUS.md` و `docs/TESTS-NEEDED.md` این محدودیت را صریح ثبت کنیم (انجام شد).
   - گزینهٔ عملی کاربر پس از swipe: دوباره باز کردن از لانچر؛ اگر سفید بود، کشتن و باز کردن مجدد
     (یا «Back» برای `moveTaskToBack` که Activity را زنده نگه می‌دارد و از swipe جلوگیری می‌کند:
     `MainActivity.onBackPressed` همین حالا `moveTaskToBack(true)` است).
2. **اگر ارتقای pin پذیرفته شود (کار آینده):** به `tao 0.35.3` + `tauri 2.13` برویم و در Rust
   `RunEvent::ActivityRequested` را مدیریت کنیم: اگر `app.webview_windows().is_empty()` پنجره را
   از کانفیگ بازسازی کنیم. این تغییری چندلایه است (Cargo، macOS/Android دوباره‌کامپایل، CI)
   و باید در یک PR مجزا با build واقعی CI انجام شود.
3. **آنچه توصیه نمی‌شود:** دور زدن BAL با `SYSTEM_ALERT_WINDOW` یا `START_ACTIVITIES_FROM_BACKGROUND`،
   یا نگه‌داشتن Activity با یک Activity شبح — این‌ها یا مجوز خاص می‌خواهند یا با سیاست‌های
   HyperOS/Play تداخل دارند و با روح «محدودیت‌های اندروید محترم» در `docs/ASSISTANT-PIPELINE-HOTFIX.md`
   ناسازگارند.

**خلاصهٔ پاسخ به پرسش Check 2:** بله، پس از swipe و نابودی Activity، **Groq/TTS کسی را ندارند که
آن‌ها را صدا بزند** (native عمداً هیچ LLM ندارد و WebView مرده است). روی pinهای فعلی این وضعیت
قابل‌رفع نیست؛ تنها رفع واقعی ارتقای tao/tauri است. تا آن زمان، رفتار درست «handoff ماندگار +
تحویل هنگام بازگشت Activity» است که همین حالا پیاده شده، با این caveat که بازگشت Activity در همان
فرایند به صفحهٔ سفید می‌رسد (بند ۱.۲).

---

## ۳. مجوز و رضایت صوتی (consent)

- `cloudAudioConsent.ts`: نوع `CloudAudioProvider = "groq" | "google" | "android"`؛
  سه secret جدا (`cloudAudioConsentAndroid/Groq/Google`) با نسخهٔ `audio-transcription-v1` و
  `cloudAudioProvider`. پیش‌فرض روی هر خطا **رد** است؛ `unconfirmedWrites` از فعال‌شدن مجدد رضایت
  قدیمی پس از نوشتن ناموفق جلوگیری می‌کند.
- `nativeSpeech.ts` `authorizeNativeSpeech()`: provider باید یکی از `android|groq|google` باشد
  **و** `hasCloudAudioConsent("android")` برقرار باشد (مجوز جداگانهٔ موتور Native/Google).
  مسیر wake (`WakeNativeSpeechPolicy.eligible`) عمداً فقط `android` را می‌پذیرد و تست دارد.
- `SecureSecretStore` فقط نام‌های allowlist‌شده (از جمله همهٔ consentها و کلیدها) را با
  AES-256-GCM و AAD می‌خواند/می‌نویسد؛ `setUserAuthenticationRequired(false)`.
- **نقص ظاهری که رفع شد:** پیام `requireCloudAudioConsent` برای provider=`android` نیز «Google»
  چاپ می‌کرد («ارسال صوت به Google… / Audio upload to Google»). اکنون برچسب درست
  `Android`/`Google`/`Groq` دارد (`providerLabel` در `cloudAudioConsent.ts`). هیچ تستی متن قبلی را
  پین نکرده بود.
- **آنچه تست‌نشده می‌ماند (دستگاه):** رفتار واقعی dialogue مجوز `RECORD_AUDIO` و
  `SpeechRecognizer` روی HyperOS؛ اینکه پس از لغو رضایت، پخش/ضبط در همان لحظه قطع شود
  (کد `AbortController` و `active` set دارد، اما تأیید دستگاه لازم است).

---

## ۴. تأخیر و کیفیت پاسخ فارسی

### آنچه از روی کد سالم است

- **بافر جمله/کلمات اول:** `FIRST_CHUNK_WORDS = 7` (`src/brain/tts/sentenceBuffer.ts:10`)؛
  `SPOKEN_HISTORY_TURNS = 4` در برابر `SENT_HISTORY_TURNS = 8`
  (`src/brain/requests/turnContext.ts:32-36`) تا prompt کوتاه‌تر زودتر به اولین توکن برسد.
- **پیش‌گرم‌سازی Edge:** JS `prewarmEdgeSpeech` (`webspeech.ts:327`) →
  `plugin:phone|edge_speech_stream { action: "prewarm" }` → Kotlin
  `EdgeTtsWebSocket.prewarm` (TLS+TLS handshake و WebSocket بدون ارسال متن؛ TTL گرم = ۲۰ ثانیه).
  این تابع از `useBrain.js:248` (`warmUp`: `preconnect` + prewarm) و `useVoice.js:335`
  (`finishListen`، **قبل از** `mic.stop()`) و `useVoice.js:200` (`startListen`→`warmUp()`) صدا زده می‌شود.
- **Groq streaming:** در `openaiCompat.ts:155` وقتی streaming درخواست شود `stream: true` و
  `maxTokensField: "max_completion_tokens"` برای Groq تنظیم می‌شود. مسیر live (voice) تک‌پرواز است
  (hedge غیرفعال، فقط بدون toolها stream)، که در `useChatTurns.js` و تست‌ها آمده است.
- **مهار «فکر کردن» مدل:** `chatThinking(cls)` (`modelPolicy.ts:31` → Rust `policy.chat_thinking`)
  در هر round چت پاس می‌شود؛ روی فراخوانی‌های chat `maxOutputTokens` ارسال نمی‌شود (فقط بعضی
  فراخوانی‌های مکانیکی) تا توکن‌های thinking بریده نشوند.
- **پرامپت فارسی:** `systemPrompt.ts` بلوک `COMPANION_PERSONA` (L20-32، لحن رفیق تهرانی،
  ممنوعیت لحن رباتیک/کتابی، ۱–۳ جمله) و در `languageSection` (L60) عبارت
  «فن بیان تو فصیح، روشن و خوش‌آهنگ باشد…». ترتیب بلوک‌ها پایدار و prefix بین زبان‌ها یکسان است
  (۶ تست در `systemPrompt.test.ts`). عبارت عیناً «لفظ و بیان» در هیچ ریویژن مخزن نبود (git grep
  روی همهٔ commitها) — این الزام به‌عنوان «شخصیت/لحن بیان» تفسیر و همان پیاده شده است.
- **پاک‌سازی متن برای گفتار:** `stripMarkdownForSpeech` (code fence، جدول→ردیف، ریاضی→واژه،
  لینک→برچسب، HTML، bold/italic، emoji، نرمال‌سازی ZWNJ و اعداد فارسی) و معادل Kotlin آن
  (`EdgeTtsText`/`TtsText`) با سقف بایت و شکستن جمله‌محور.

### آنچه **اندازه‌گیری نشده** (باید روی دستگاه)

هیچ عدد تأخیر واقعی (از پایان گفتار کاربر تا اولین صدای Dilara) در مخزن یا این نشست وجود ندارد.
`docs/PIPELINE-HOTFIX-CHECKPOINT.md` نیز همین را به‌عنوان کار باز ثبت کرده است. اندازه‌گیری باید
روی Redmi با consent Edge انجام شود (بند ۸ در TESTS-NEEDED).

---

## ۵. TTS: مسیر System TTS حذف شده و پاسخ‌های انگلیسی/خطای موتور

- **وضعیت:** `PhonePlugin.systemSpeak` به‌صورت سخت `failSpeech("Android System TTS is disabled…")`
  بود؛ یعنی هیچ مسیر System TTS باقی نمانده و **عمداً** هم همین است (تست‌های contract و
  `nex-voice-assets.test.mjs` وجود `TextToSpeech(` را در `PhonePlugin` ممنوع کرده‌اند).
- **نقص واقعی (رفع شد):** `startSpeech` متن را با `TtsSegments.split(text, defaultPersian = ttsLanguage == "fa")`
  به «تکه‌های فارسی/لاتین» می‌شکست و `playParts`:
  - اگر تکه فارسی بود و `embeddedReady()`، به موتور داخلی می‌داد؛
  - **هر چیز دیگر** (هر کلمهٔ لاتین مثل «Groq/API/Redmi» در پاسخ فارسی، یا کل پاسخ انگلیسی چون
    `ttsLanguage == "en"` همه را لاتین می‌کند، یا `error != null` از موتور داخلی) به `systemSpeak`
    می‌رفت که همیشه شکست می‌خورد ⇒ **کل پاسخ قطع می‌شد و صدایی پخش نمی‌شد**.
  - **پچ:** `playParts` اکنون همهٔ تکه‌ها (فارسی و لاتین) را به همان موتور داخلی `embedded`
    می‌دهد؛ اگر موتور داخلی آماده نباشد، یک‌بار با پیام روشن
    «Built-in voice unavailable and Android System TTS is disabled. Select Microsoft Edge with cloud voice consent.»
    شکست می‌خورد. اگر موتور داخلی وسط کار `error` بدهد، به‌جای فرستادن به System TTS با پیام
    «Built-in voice playback failed: …» شکست می‌خورد. تابع مردهٔ `systemSpeak` حذف و کامنت‌های
    گمراه‌کنندهٔ «Latin runs on the phone's own engine / English unchanged» اصلاح شد.
  - توجه: `embedded` (Piper فارسی ganji_adabi) برای تلفظ کلمات لاتین به espeak-ng تکیه می‌کند؛
    این بهتر از قطع کامل پاسخ است، اما کیفیت تلفظ لاتین/انگلیسی با این موتور **باید روی دستگاه
    شنیده شود** (به TESTS-NEEDED اضافه شد).
- **باقیماندهٔ بی‌ضرر (پاک‌سازی‌نشده):** فیلد `tts: TextToSpeech?` (L646)،
  `ttsReady`/`ttsInitializationFinished`/`ensureTts`/`configureTtsVoice`/`pickTtsVoice` و
  `advanceSystemSpeech`/`failSystemSpeech`/`systemAdvance`/`systemUtteranceId` و شاخهٔ `"system"`
  در گزارش `tts_engine` (L1424) حالا بی‌اثرند چون هیچ‌جا `tts` ساخته نمی‌شود. حذف کامل آن‌ها
  یک پاک‌سازی بزرگ‌تر است؛ چون هیچ‌کدام در زمان اجرا مسیر TTS را عوض نمی‌کنند، در این پچ جراحی
  دست نخورده‌اند. `pollSpeaking` برای `tts_engine` وقتی موتور داخلی آماده باشد `"embedded"` و
  در غیر این صورت `"none"` می‌دهد.
- **رابط کاربری:** در Settings موبایل سه گزینه دارد: `android` (که در واقع موتور داخلی/عمومی
  است و متن آن «Android — on-device, private»)، `gemini`، `edge`. اگر buildی بدون موتور داخلی
  ساخته شود، گزینهٔ `android` اکنون با پیام روشن شکست می‌خورد (به‌جای سکوت) — همان رفتار fail-closed.

---

## ۶. بسته‌بندی و انتشار

- **نسخه fail-closed:** `gen/android/app/build.gradle.kts:20-29` مقدار `versionCode/versionName`
  را از `tauri.properties` می‌خواند (پیش‌فرض ۳۰۲۰۰۰۳/۳٫۲٫۰) و اگر با `require(versionCode == 3020003 && versionName == "3.2.0")`
  نخواند build را می‌شکند. CI در `build-apk.yml:208-212` خروجی APK را با `tauri.conf.json`
  (`bundle.android.versionCode` و `version`) مقایسه می‌کند.
- **امضا:** `signing/nex-stable-debug.keystore` **نسخه‌دار** است (عمومی/جامعه؛ در `.gitignore` فقط
  `*.keystore` عمومی رد شده و این فایل با `git ls-files` ردیابی می‌شود — یعنی در مخزن هست)،
  v1+v2 فعال، `keyAlias=androiddebugkey`. `require(stableKeystore.isFile)` fail-closed است.
- **cleartext:** در release `usesCleartextTraffic=true` با توضیح درون‌فایل (اتصال `ws://` روی
  تونل Tailscale؛ WireGuard لایهٔ محرمانگی است) — آگاهانه و مستند است.
- **R8/minify:** release `isMinifyEnabled = true` با `proguardFiles` از `**/*.pro`؛ debug
  `keepDebugSymbols` برای هر چهار ABI. (یادداشت `docs/STATUS.md`: `proguard-tauri.pro`
  gitignore است و باید در clean worktree تولید شود.)
- **ABI/نسخه SDK:** `minSdk 24`, `targetSdk/compileSdk 34`, `applicationId com.arvo.app`.
- **تست‌های contract بسته‌بندی:** `companion-bridge-contract.test.mjs` (نسخه/امضا/manifest و
  سقف ۱۰ ثانیه wake lock) و `nex-voice-assets.test.mjs` (hash و فرمت janam.wav، ممنوعیت
  TextToSpeech) سبز هستند.
- **build و release این دور:** commit `7b346c2` روی شاخه push شد و workflow `build-apk.yml`
  (CI run `50039872741`) با موفقیت کامل شد؛ release
  [`nex-arm64-50039872741-1`](https://github.com/m95456749-glitch/Jirius/releases/tag/nex-arm64-50039872741-1)
  منتشر شد (APK `NEX-3.2.0-stable-arm64.apk`، ۱۱۱٬۴۸۵٬۱۶۷ بایت، همان اندازه/نسخهٔ ۳٫۲٫۰/۳۰۲۰۰۰۳؛
  این run کامپایل Kotlin اصلاح‌شده (`PhonePlugin.kt`) و باندل وب با `cloudAudioConsent.ts` را
  اثبات می‌کند). build قبلی `nex-arm64-49959252318-1` (`041915d`) بدون این دو رفع بود.

---

## ۷. تغییرات این دور (فقط دو فایل، جراحی)

1. `jarvis-studio-gui/src-tauri/tauri-plugin-phone/android/src/main/java/PhonePlugin.kt`
   - `playParts`: همهٔ تکه‌ها (فارسی+لاتین) به موتور داخلی؛ حذف `systemSpeak`؛ پیام‌های روشن
     برای «موتور داخلی نیست» و «موتور داخلی خطا داد»؛ اصلاح کامنت `startSpeech`.
   - هیچ کلاس/امضا/دستور تازه‌ای اضافه نشد؛ تست‌های contract (۳۸/۳۸) سبز.
2. `jarvis-studio-gui/src/brain/platform/cloudAudioConsent.ts`
   - افزودن `providerLabel` تا پیام رضایت برای `android` «Android» بگوید نه «Google».

هیچ فایلی حذف، هیچ شاخه‌ای عوض، و هیچ فایل خارج از این دو ویرایش نشد. (سند جدید همین گزارش هم
اضافه شده است.)

## ۸. اعتبارسنجی انجام‌شده در این محیط

- `node --test scripts/*.test.mjs`: **۳۸/۳۸ pass** (شامل contractهای wake/voice/packaging).
- `jarvis-studio-gui`: پس از `npm ci` —
  `npm run typecheck`: **بدون خطا**؛ `npm run lint`: **۰ error، ۳ warning موجود**؛
  `npx vitest run --config vitest.voice-dryrun.config.mjs`: **۲۱۷ pass (۱۲ فایل)**؛
  `npx vitest run --config vitest.audio.config.mjs`: **۲۶۲ pass (۲۰ فایل)**.
- کامپایل Kotlin/Rust در این محیط ممکن نیست (بدون `cargo`/`kotlinc`/Android SDK)؛ CI باید
  `PhonePlugin.kt` را کامپایل کند. `vitest` با کانفیگ پیش‌فرض به `cargo` نیاز دارد و اجرا نشد.
- **هیچ تست دستگاه/آکوستیک/تأخیر اجرا نشد.**

## ۹. موارد افزوده‌شده به `docs/TESTS-NEEDED.md`

- تأیید روی Redmi 13X: janam → native STT بدون لمس (صفحهٔ روشن/قفل)،
  `poll_wake_word`/`wake-entry`، و بقای سرویس پس از swipe.
- تأیید رفتار پس از swipe: پس از نابودی Activity، بازکردن مجدد (سفید/سالم) و ثبت نتیجه.
- تأیید پخش پاسخ‌های مخلوط فارسی+لاتین و پاسخ کامل انگلیسی با موتور داخلی (رفع بند ۵).
- اندازه‌گیری تأخیر واقعی پایان‌گفتار→اولین صدا با Edge/Dilara.
- لغو رضایت در میانهٔ ضبط/پخش روی HyperOS.
