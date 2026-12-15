import { describe, expect, it } from "vitest";
import { persianToEnglishCommand } from "./persianCommands";

describe("persianToEnglishCommand", () => {
  it("normalizes everyday spoken device and app commands without a model round", () => {
    expect(persianToEnglishCommand("چراغ‌قوه رو روشن کن")).toBe("turn on the flashlight");
    expect(persianToEnglishCommand("صدا رو کم کن")).toBe("turn the volume down");
    expect(persianToEnglishCommand("صدا رو زیاد کن")).toBe("turn the volume up");
    expect(persianToEnglishCommand("برنامه تلگرام رو باز کن")).toBe("open telegram");
    expect(persianToEnglishCommand("چراغ رو روشن نکن")).toBe("چراغ رو روشن نکن");
  });

  it("translates the everyday Persian commands", () => {
    expect(persianToEnglishCommand("چراغ را روشن کن")).toBe("turn on the flashlight");
    expect(persianToEnglishCommand("چراغ خاموش")).toBe("turn off the flashlight");
    expect(persianToEnglishCommand("روشن کن چراغ رو")).toBe("turn on the flashlight");
    expect(persianToEnglishCommand("زمان‌سنج ۵ دقیقه")).toBe("set a timer for 5 minute");
    expect(persianToEnglishCommand("تایمر برای ۹۰ ثانیه")).toBe("set a timer for 90 second");
    expect(persianToEnglishCommand("صدا را ۵۰ کن")).toBe("set volume to 50");
    expect(persianToEnglishCommand("صدا را بالا کن")).toBe("turn the volume up");
    expect(persianToEnglishCommand("آلارم ساعت ۷ صبح")).toBe("set an alarm for 7 in the morning");
    expect(persianToEnglishCommand("یوتیوب باز کن")).toBe("open youtube");
    expect(persianToEnglishCommand("باز کن واتساپ")).toBe("open whatsapp");
    expect(persianToEnglishCommand("گوشی را قفل کن")).toBe("lock the phone");
    expect(persianToEnglishCommand("ساعت چنده؟")).toBe("what time is it");
    expect(persianToEnglishCommand("تاریخ چیه؟")).toBe("what's the date");
  });

  it("translates a chain, joined for the core", () => {
    expect(persianToEnglishCommand("چراغ روشن کن و زمان‌سنج ۲ دقیقه")).toBe(
      "turn on the flashlight and set a timer for 2 minute",
    );
  });

  it("leaves English and unrecognised Persian untouched", () => {
    expect(persianToEnglishCommand("turn on the torch")).toBe("turn on the torch");
    expect(persianToEnglishCommand("خداحافظ")).toBe("خداحافظ");
    expect(persianToEnglishCommand("به مامانم زنگ بزن")).toBe("به مامانم زنگ بزن");
  });
});
