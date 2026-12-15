import assert from "node:assert/strict";
import test from "node:test";
import { determineTriage } from "../src/lib/snow-triage";

test("薬不足の明示選択は至急確認になる", () => {
  assert.deepEqual(determineTriage(["lack_medicine"], []), {
    level: "urgent_confirmation",
    reasons: ["selected:lack_medicine"],
  });
});

test("AIの移動困難候補は人手による至急確認へ回す", () => {
  assert.deepEqual(determineTriage([], ["unable_to_move"]), {
    level: "urgent_confirmation",
    reasons: ["ai_signal_requires_human_confirmation:unable_to_move"],
  });
});

test("玄関埋没は優先になる", () => {
  assert.deepEqual(determineTriage(["snow_blocked_entrance"], []), {
    level: "priority",
    reasons: ["selected:snow_blocked_entrance"],
  });
});

test("優先ルールに該当しない報告は通常になる", () => {
  assert.deepEqual(determineTriage(["lack_food"], ["lack_food"]), {
    level: "normal",
    reasons: ["no_priority_rule_matched"],
  });
});
