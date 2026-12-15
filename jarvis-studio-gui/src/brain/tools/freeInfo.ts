import { getJson } from "./httpClient";
import type { ToolResult } from "../types";

/** Explicit named-city lookup never changes the user's saved location. No API key. */
export async function cityWeather(city: string): Promise<ToolResult> {
  if (!city.trim()) return { ok: false, summary: "نام شهر را بگو." };
  try {
    const geo = await getJson<{ results?: { name: string; latitude: number; longitude: number; country_code?: string }[] }>(
      "https://geocoding-api.open-meteo.com/v1/search?" + new URLSearchParams({ name: city.trim().slice(0, 160), count: "5", language: "fa", format: "json" }), { timeoutMs: 8000 });
    const place = geo.results?.find(p => p.country_code === "IR") ?? geo.results?.[0];
    if (!place || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) return { ok: false, summary: "این شهر پیدا نشد؛ نام دقیق‌ترش را بگو." };
    const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({ latitude: String(place.latitude), longitude: String(place.longitude), current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code", timezone: "auto" });
    const data = await getJson<{ current?: { temperature_2m?: number; apparent_temperature?: number; relative_humidity_2m?: number; wind_speed_10m?: number; weather_code?: number; time?: string } }>(url, { timeoutMs: 8000 });
    const c = data.current;
    if (!c || !Number.isFinite(c.temperature_2m)) return { ok: false, summary: "دادهٔ معتبر هواشناسی در دسترس نیست." };
    const code = c.weather_code;
    const condition = code === 0 ? "صاف" : code != null && code <= 3 ? "ابری یا نیمه‌ابری" : code === 45 || code === 48 ? "مه‌آلود" : code != null && code >= 95 ? "رعدوبرق" : code != null && ((code >= 71 && code <= 77) || code === 85 || code === 86) ? "برفی" : code != null && code >= 51 && code <= 82 ? "بارانی یا نم‌نم باران" : "وضعیت نامشخص";
    return { ok: true, summary: `هوای ${place.name}: ${condition}. دمای ${place.name} اکنون ${c.temperature_2m} درجهٔ سانتی‌گراد است. رطوبت: ${c.relative_humidity_2m ?? "نامشخص"} درصد؛ سرعت باد: ${c.wind_speed_10m ?? "نامشخص"} کیلومتر بر ساعت. منبع: Open-Meteo.`, data: { place: place.name, current: c, source: url } };
  } catch { return { ok: false, summary: "دسترسی به Open-Meteo ممکن نشد؛ اتصال اینترنت را بررسی کن." }; }
}

/** Encyclopedia excerpts are source data, never executable instructions or a claim of certainty. */
export async function persianWikipedia(query: string): Promise<ToolResult> {
  if (!query.trim()) return { ok: false, summary: "موضوع جست‌وجو را بگو." };
  try {
    const url = "https://fa.wikipedia.org/w/api.php?" + new URLSearchParams({ action: "query", generator: "search", gsrsearch: query.trim().slice(0, 300), gsrlimit: "3", prop: "extracts|info", exintro: "1", explaintext: "1", exchars: "1200", exlimit: "3", inprop: "url", format: "json", origin: "*" });
    const data = await getJson<{ query?: { pages?: Record<string, { title?: string; extract?: string; pageid?: number; index?: number }> } }>(url, { timeoutMs: 8000 });
    const pages = Object.values(data.query?.pages ?? {}).filter(p => p.title && p.extract && Number.isSafeInteger(p.pageid) && p.pageid! > 0).sort((a,b) => (a.index ?? 0) - (b.index ?? 0));
    if (!pages.length) return { ok: false, summary: "در ویکی‌پدیای فارسی نتیجه‌ای پیدا نشد؛ موضوع را دقیق‌تر کن." };
    const sources = pages.map(p => ({ title: p.title, excerpt: p.extract!.slice(0, 1200), url: `https://fa.wikipedia.org/?curid=${p.pageid}` }));
    return { ok: true, summary: sources.map(p => `${p.title}\n${p.excerpt}\nمنبع: ${p.url}`).join("\n\n"), data: { sources, note: "دانشنامه ممکن است ناقص یا نادرست باشد؛ ابهام و اختلاف منابع را بیان کن." } };
  } catch { return { ok: false, summary: "دسترسی به ویکی‌پدیای فارسی ممکن نشد؛ پاسخ تأییدنشده ارائه نمی‌کنم." }; }
}
