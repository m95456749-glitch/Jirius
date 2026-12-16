import { afterEach, expect, it, vi } from "vitest";
vi.mock("./httpClient", () => ({ getJson: vi.fn() }));
import { getJson } from "./httpClient";
import { cityWeather, persianWikipedia } from "./freeInfo";
const json = vi.mocked(getJson);
afterEach(() => vi.resetAllMocks());
it("looks up an Iranian city without a key or changing pinned location", async () => {
  json.mockResolvedValueOnce({ results: [{ name: "شیراز", latitude: 29.6, longitude: 52.5, country_code: "IR" }] }).mockResolvedValueOnce({ current: { temperature_2m: 22, relative_humidity_2m: 40, wind_speed_10m: 8 } });
  expect(await cityWeather("شیراز")).toMatchObject({ ok: true, summary: expect.stringContaining("22") });
  expect(json.mock.calls[0]![0]).toContain("geocoding-api.open-meteo.com");
  expect(json.mock.calls[1]![0]).toContain("latitude=29.6");
});
it("does not invent weather for missing cities, malformed responses or outages", async () => {
  json.mockResolvedValueOnce({ results: [] });
  expect((await cityWeather("نامعتبر")).ok).toBe(false);
  json.mockRejectedValueOnce(new Error("offline"));
  expect((await cityWeather("تهران")).ok).toBe(false);
  json.mockResolvedValueOnce({ results: [{ name: "تهران", latitude: 35, longitude: 51 }] }).mockResolvedValueOnce({ current: {} });
  expect((await cityWeather("تهران")).ok).toBe(false);
});
it("returns bounded Persian encyclopedia excerpts with canonical citations", async () => {
  json.mockResolvedValueOnce({ query: { pages: { 12: { title: "ابن سینا", extract: "پزشک و فیلسوف", pageid: 12 } } } });
  const result = await persianWikipedia("ابن سینا");
  expect(result).toMatchObject({ ok: true, summary: expect.stringContaining("https://fa.wikipedia.org/?curid=12") });
  expect(json.mock.calls[0]![0]).toContain("fa.wikipedia.org/w/api.php");
});
it("reports empty results and network errors honestly", async () => {
  expect((await persianWikipedia("")).ok).toBe(false);
  json.mockResolvedValueOnce({});
  expect((await persianWikipedia("موضوع")).ok).toBe(false);
  json.mockRejectedValueOnce(new Error("offline"));
  expect((await persianWikipedia("موضوع")).ok).toBe(false);
});
