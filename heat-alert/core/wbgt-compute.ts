// heat-alert/core/wbgt-compute.ts
// 生の気象データ（気温・湿度・日射・風）から WBGT を自前計算する純ロジック（LLM不使用）。
// 屋外WBGT = 0.7*Tnwb + 0.2*Tg + 0.1*Ta
//   Tnwb: 自然湿球…Stull(2011)近似 / Tg: 黒球…日射・風から推定 / Ta: 気温
// 注意：推定であり実測ではない。厳密にはLiljegren(2008)が上位互換。

export interface WeatherInput {
  tempC: number; humidity: number; solar?: number; windMs?: number;
}
export interface WbgtResult {
  wbgt: number; mode: "outdoor" | "shade"; tnwb: number; tg: number;
}
const round1 = (x: number) => Math.round(x * 10) / 10;

export function vaporPressure(tempC: number, rh: number): number {
  const es = 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  return (rh / 100) * es;
}
export function wetBulbStull(tempC: number, rh: number): number {
  const T = tempC;
  const RH = Math.min(99, Math.max(5, rh));
  return (
    T * Math.atan(0.151977 * Math.sqrt(RH + 8.313659)) +
    Math.atan(T + RH) - Math.atan(RH - 1.676331) +
    0.00391838 * Math.pow(RH, 1.5) * Math.atan(0.023101 * RH) - 4.686035
  );
}
export function globeTemp(tempC: number, solarWm2: number, windMs: number): number {
  const w = Math.max(0.5, windMs);
  const windFactor = 0.1 + 0.9 * Math.exp(-0.2 * w);
  return tempC + 0.017 * Math.max(0, solarWm2) * windFactor;
}
export function computeWbgt(input: WeatherInput): WbgtResult {
  const { tempC, humidity } = input;
  const tnwb = wetBulbStull(tempC, humidity);
  const hasSolar = typeof input.solar === "number" && (input.solar as number) > 0;
  if (hasSolar) {
    const tg = globeTemp(tempC, input.solar as number, input.windMs ?? 1);
    const wbgt = 0.7 * tnwb + 0.2 * tg + 0.1 * tempC;
    return { wbgt: round1(wbgt), mode: "outdoor", tnwb: round1(tnwb), tg: round1(tg) };
  }
  const wbgt = 0.7 * tnwb + 0.3 * tempC;
  return { wbgt: round1(wbgt), mode: "shade", tnwb: round1(tnwb), tg: round1(tempC) };
}
