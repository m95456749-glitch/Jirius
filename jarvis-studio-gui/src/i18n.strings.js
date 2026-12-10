/* Persian UI strings, keyed by their English source (see i18n.js).
 *
 * Only Persian lives here: English is the key, so an untranslated string falls back to
 * English and the interface can be translated gradually. Keep the keys byte-for-byte the
 * source string the component passes to `t()`.
 */
import { registerStrings } from "./i18n";

registerStrings("fa", {
  // Common chrome
  Settings: "تنظیمات",
  Close: "بستن",
  Send: "ارسال",
  Stop: "توقف",
  Cancel: "لغو",
  Save: "ذخیره",
  Delete: "حذف",
  Remove: "حذف",
  Search: "جست‌وجو",
  On: "روشن",
  Off: "خاموش",
  Auto: "خودکار",
  Connected: "متصل",
  "Not set": "تنظیم نشده",
  Advanced: "پیشرفته",
  Today: "امروز",
  Language: "زبان",
  Voice: "صدا",
  Chat: "گفتگو",
  Memory: "حافظه",
  Skills: "مهارت‌ها",
  Ideas: "ایده‌ها",
  Capabilities: "توانایی‌ها",
  Interface: "رابط کاربری",
  "Home screen": "صفحه اصلی",

  // Jirius language picker
  "Interface language": "زبان رابط کاربری",
  "The interface and assistant language.": "زبان رابط کاربری و دستیار.",
  Persian: "فارسی",
  English: "انگلیسی",
  "Jirius speaks and answers in the language you choose here.":
    "جیریوس به زبانی که اینجا انتخاب می‌کنید صحبت می‌کند و پاسخ می‌دهد.",
});
