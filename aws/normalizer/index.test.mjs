import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { parseModelOutput, verifySignature } from "./index.mjs";

test("有効なHMAC署名を受け入れる", () => {
  const secret = "x".repeat(32);
  const timestamp = "1785456000";
  const body = JSON.stringify({ rawText: "雪で出られない" });
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  assert.equal(
    verifySignature({ timestamp, signature, body, secret, nowSeconds: 1785456000 }),
    true
  );
});

test("5分を超えた署名と改ざん本文を拒否する", () => {
  const secret = "x".repeat(32);
  const timestamp = "1785456000";
  const body = "{}";
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  assert.equal(
    verifySignature({ timestamp, signature, body, secret, nowSeconds: 1785456301 }),
    false
  );
  assert.equal(
    verifySignature({ timestamp, signature, body: '{"changed":true}', secret, nowSeconds: 1785456000 }),
    false
  );
});


test("NovaのMarkdown付きJSONを行政向け形式へ正規化する", () => {
  const result = parseModelOutput(
    "敷衍は不要です。\n\`\`\`json\n" +
      '{"standardJapanese":"ストーブがつかなくて、寒くて動けない。",' +
      '"shortSummary":"暖房が使えず移動困難",' +
      '"signals":["heating_problem","unable_to_move","not_allowed"],' +
      '"confidence":"high","needsConfirmation":true,' +
      '"confirmationQuestion":"けがや息苦しさはありますか？"}' +
      "\n\`\`\`",
  );

  assert.deepEqual(result, {
    standardJapanese: "ストーブがつかなくて、寒くて動けない。",
    shortSummary: "暖房が使えず移動困難",
    signals: ["heating_problem", "unable_to_move"],
    confidence: "high",
    needsConfirmation: true,
    confirmationQuestion: "けがや息苦しさはありますか？",
  });
});

test("必須の標準語がないモデル応答を拒否する", () => {
  assert.throws(
    () =>
      parseModelOutput(
        JSON.stringify({
          standardJapanese: "",
          shortSummary: "要約",
          signals: [],
          confidence: "low",
          needsConfirmation: true,
          confirmationQuestion: null,
        }),
      ),
    /bedrock_required_text_missing/,
  );
});
