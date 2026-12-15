import assert from "node:assert/strict";
import test from "node:test";
import { safeFallback } from "../src/lib/aws-normalizer";

test("暖房停止と移動困難の方言を標準語へ安全に変換する", () => {
  const result = safeFallback("ストーブつかねて、さーめて動けね");

  assert.equal(
    result.standardJapanese,
    "ストーブがつかなくて、寒くて動けない。",
  );
  assert.equal(result.mode, "fallback");
  assert.equal(result.confidence, "medium");
  assert.ok(result.signals.includes("heating_problem"));
  assert.ok(result.signals.includes("unable_to_move"));
});

test("豪雪と玄関閉塞の方言を標準語へ安全に変換する", () => {
  const result = safeFallback("雪よーけ降って玄関出らんね");

  assert.equal(
    result.standardJapanese,
    "雪がたくさん降って、玄関から出られない。",
  );
  assert.ok(result.signals.includes("snow_blocked_entrance"));
});

test("明示選択はBedrock障害時もシグナルとして保持する", () => {
  const result = safeFallback("灯油が残り少ない", ["lack_kerosene"]);

  assert.ok(result.signals.includes("lack_kerosene"));
  assert.equal(result.confidence, "low");
});
