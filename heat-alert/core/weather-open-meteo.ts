// heat-alert/core/weather-open-meteo.ts
// キー不要の Open-Meteo から気温/湿度/日射/風を取得し、今日の最高WBGTを内製計算で返す。
// ※無料枠は非商用。商用化時は有料/自前ホスト/気象庁へ差し替え。ここを替えれば別ソースに変更可。
import { computeWbgt, type WeatherInput } from "./wbgt-compute";

const BASE = "https://api.open-meteo.com/v1/forecast";

export interface TodayWbgt {
  wbgtMax: number; atHour: string | null;
  detail: WeatherInput & { mode: "outdoor" | "shade" };
}
export async function fetchTodayWbgt(
  lat: number, lon: number, fetchImpl: typeof fetch = fetch
): Promise<TodayWbgt | null> {
  const params = new URLSearchParams({
    latitude: String(lat), longitude: String(lon),
    hourly: "temperature_2m,relative_humidity_2m,shortwave_radiation,wind_speed_10m",
    wind_speed_unit: "ms", timezone: "Asia/Tokyo", forecast_days: "1",
  });
  const res = await fetchImpl(`${BASE}?${params.toString()}`);
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  const j: any = await res.json();
  const h = j?.hourly;
  if (!h || !Array.isArray(h.time) || h.time.length === 0) return null;

  let best: TodayWbgt | null = null;
  for (let i = 0; i < h.time.length; i++) {
    const input: WeatherInput = {
      tempC: h.temperature_2m?.[i], humidity: h.relative_humidity_2m?.[i],
      solar: h.shortwave_radiation?.[i], windMs: h.wind_speed_10m?.[i],
    };
    if (typeof input.tempC !== "number" || typeof input.humidity !== "number") continue;
    const r = computeWbgt(input);
    if (!best || r.wbgt > best.wbgtMax) {
      best = { wbgtMax: r.wbgt, atHour: h.time[i] ?? null, detail: { ...input, mode: r.mode } };
    }
  }
  return best;
}
