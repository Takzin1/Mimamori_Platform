// heat-alert/api/heat-native.ts
// 内製WBGT版の API。/api/heat をこれに向ける。出力形は既存互換なのでUIは無改修。本番でLLM不使用。
import type { NextApiRequest, NextApiResponse } from "next";
import { fetchTodayWbgt } from "../core/weather-open-meteo";
import { buildStatus, errorStatus } from "../core/wbgt";
import { getMockStatus } from "../core/mock";
import type { HeatStatus } from "../core/types";

const LAT = Number(process.env.HEAT_LAT ?? "35.9986");   // 横瀬町（既定）
const LON = Number(process.env.HEAT_LON ?? "139.0997");
const SOURCE = "気象データ(Open-Meteo)より自算出のWBGT推定";
const ALLOW_MOCK = process.env.NODE_ENV !== "production" || process.env.HEAT_ALLOW_MOCK === "1";
const TTL_MS = 10 * 60 * 1000;
let cache: { at: number; data: HeatStatus } | null = null;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (ALLOW_MOCK && typeof req.query.mock === "string") {
    return res.status(200).json(getMockStatus(req.query.mock));
  }
  if (cache && Date.now() - cache.at < TTL_MS) {
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=300");
    return res.status(200).json(cache.data);
  }
  try {
    const today = await fetchTodayWbgt(LAT, LON);
    const data: HeatStatus = today == null ? errorStatus(SOURCE) : buildStatus(today.wbgtMax, SOURCE);
    cache = { at: Date.now(), data };
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=300");
    return res.status(200).json(data);
  } catch (e) {
    console.error("heat-native error", e);
    return res.status(200).json(cache?.data ?? errorStatus(SOURCE));
  }
}
