import { describe, expect, it } from "vitest";
import { prepareTtsText } from "./formatting";
import {
  ENABLE_PRONUNCIATION_NORMALIZER,
  normalizeEnglishTechnicalTermsForPersianTts,
  normalizeForTts,
} from "./pronunciationNormalizer";

describe("Persian TTS pronunciation normalizer", () => {
  it("phoneticizes short isolated tech tokens but preserves complete English phrases", () => {
    const raw = "CPU, Wi-Fi, RAM, Update, Android";
    expect(normalizeEnglishTechnicalTermsForPersianTts(raw)).toBe(
      "سی‌پی‌یو, وای‌فای, رَم, آپدیت, اندروید",
    );
    expect(normalizeEnglishTechnicalTermsForPersianTts("Wi-Fi CPU")).toBe("وای‌فای سی‌پی‌یو");
    const loanwords = {
      Meeting: "میتینگ", Team: "تیم", Bluetooth: "بلوتوث", "Wi-Fi": "وای‌فای",
      CPU: "سی‌پی‌یو", RAM: "رَم", Update: "آپدیت", Online: "آنلاین",
      Offline: "آفلاین", Android: "اندروید", App: "اپ", Settings: "ستینگز",
      busy: "بیزی", Busy: "بیزی", coffee: "کافی", Coffee: "کافی",
      relax: "ریلکس", Relax: "ریلکس", plan: "پلن", Plan: "پلن",
      ok: "اوکی", okay: "اوکی", OK: "اوکی", call: "کال", Call: "کال",
      chat: "چت", Chat: "چت", free: "فری", Free: "فری", full: "فول", Full: "فول",
      mood: "مود", Mood: "مود", vibe: "وایب", Vibe: "وایب", cool: "کول", Cool: "کول",
      fun: "فان", Fun: "فان", text: "تکست", Text: "تکست", voice: "ویس", Voice: "ویس",
      task: "تسک", Task: "تسک", project: "پروژه", Project: "پروژه", check: "چک", Check: "چک",
      link: "لینک", Link: "لینک", sorry: "ساری", Sorry: "ساری", thanks: "تنکس", Thanks: "تنکس",
      like: "لایک", Like: "لایک", story: "استوری", Story: "استوری", post: "پست", Post: "پست",
      page: "پیج", Page: "پیج", save: "سیو", Save: "سیو", safe: "سیف", Safe: "سیف",
      edit: "ادیت", Edit: "ادیت", reset: "ریست", Reset: "ریست", charge: "شارژ", Charge: "شارژ",
    };
    for (const [input, expected] of Object.entries(loanwords)) {
      expect(normalizeEnglishTechnicalTermsForPersianTts(input)).toBe(expected);
    }
    expect(normalizeEnglishTechnicalTermsForPersianTts("The early bird catches the worm")).toBe(
      "The early bird catches the worm",
    );
    expect(normalizeEnglishTechnicalTermsForPersianTts("Bluetooth, Wi-Fi: Online?"))
      .toBe("بلوتوث, وای‌فای: آنلاین?");
    expect(normalizeEnglishTechnicalTermsForPersianTts("**Bluetooth**, __Online__"))
      .toBe("**بلوتوث**, __آنلاین__");
    expect(
      prepareTtsText(
        normalizeEnglishTechnicalTermsForPersianTts("**Bluetooth**, __Online__"),
        "fa",
      ),
    ).toBe("بلوتوث، آنلاین");
    expect(normalizeEnglishTechnicalTermsForPersianTts("سلام، امروز هوا چطوره؟"))
      .toBe("سلام، امروز هوا چطوره؟");
    expect(normalizeEnglishTechnicalTermsForPersianTts("MicroKernel, Cache!"))
      .toBe("MicroKernel, Cache!");
    expect(raw).toBe("CPU, Wi-Fi, RAM, Update, Android");
  });
  it("transliterates and strips Markdown only in an ephemeral TTS copy", () => {
    const raw = "**Meeting**, *Team*, __Bluetooth__,\n# Wi-Fi";
    const ttsCopy = prepareTtsText(normalizeEnglishTechnicalTermsForPersianTts(raw), "fa");
    expect(ttsCopy).toBe("میتینگ، تیم، بلوتوث،\nوای‌فای");
    expect(raw).toBe("**Meeting**, *Team*, __Bluetooth__,\n# Wi-Fi");
  });

  it("ships enabled, bypasses exactly when disabled, and leaves the raw input untouched", () => {
    expect(ENABLE_PRONUNCIATION_NORMALIZER).toBe(true);
    const raw = "  Python,,,  کشتی  ";
    const snapshot = raw;
    expect(normalizeForTts(raw, false)).toBe(raw);
    expect(normalizeForTts(raw)).not.toBe(raw);
    expect(raw).toBe(snapshot);
  });

  it("resolves کشتی only from nearby sports or maritime context", () => {
    expect(normalizeForTts("مسابقهٔ کشتی در میدان ورزش", false)).toBe("مسابقهٔ کشتی در میدان ورزش");
    expect(normalizeForTts("مسابقهٔ کشتی در میدان ورزش")).toContain("کُشتی");
    expect(normalizeForTts("کشتی در بندر و دریا غرق شد")).toContain("کِشتی");
    expect(normalizeForTts("کشتی روی آب بود")).toBe("کشتی روی آب بود");
  });

  it("distinguishes مهر by nearby affection/month versus official context", () => {
    expect(normalizeForTts("ماه مهر و هوای پاییز")).toContain("مِهر");
    expect(normalizeForTts("مهر سال ۱۴۰۳")).toContain("مِهر");
    expect(normalizeForTts("مهر رسمی کنار امضا و پرونده اداری")).toContain("مُهر");
  });

  it("distinguishes گل by nearby soil versus flower context", () => {
    expect(normalizeForTts("گل و خاک بعد از باران")).toContain("گِل");
    expect(normalizeForTts("گل زیبا در باغچه و گلدان")).toContain("گُل");
  });

  it("distinguishes شش as a number or a lung only with local cues", () => {
    expect(normalizeForTts("عدد شش و شش دانگ خانه")).toContain("شِش");
    expect(normalizeForTts("شش و تنفس و ریه")).toContain("شُش");
    expect(normalizeForTts("شش نفر آمدند")).toBe("شش نفر آمدند");
  });

  it("speaks times, years, percentages, codes, and general numbers naturally", () => {
    expect(normalizeForTts("ساعت ۱۴:۳۰")).toBe("ساعت چهارده و سی دقیقه");
    expect(normalizeForTts("ساعت 2:30")).toBe("ساعت دو و نیم");
    expect(normalizeForTts("سال ۱۴۰۳")).toBe("سال هزار و چهارصد و سه");
    expect(normalizeForTts("۲۵٪ و 25%")).toBe("بیست و پنج درصد و بیست و پنج درصد");
    expect(normalizeForTts("کد ۵۹۲۰")).toBe("کد پنج نه دو صفر");
    expect(normalizeForTts("تعداد 42")).toBe("تعداد چهل و دو");
  });

  it("preserves English terms while cleaning bilingual punctuation and ZWNJ", () => {
    expect(normalizeForTts("Python , Wi-Fi  Cache, Android Update")).toBe(
      "Python، Wi-Fi Cache، Android Update",
    );
    expect(normalizeForTts("می رود و خانه ها و بزرگ تر و بهترین ها")).toBe(
      "می‌رود و خانه‌ها و بزرگ‌تر و بهترین‌ها",
    );
    expect(normalizeForTts("Android 14.0 update")).toBe("Android چهارده ممیز صفر update");
  });
});
