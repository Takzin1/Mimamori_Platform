import assert from "node:assert/strict";
import test from "node:test";
import { normalizerErrorCode } from "../src/pages/api/snow-normalizer-health";

test("Bedrock診断エラーを秘密情報を含まないコードへ変換する", () => {
  assert.equal(
    normalizerErrorCode(new Error("normalizer:not_configured")),
    "not_configured",
  );
  assert.equal(
    normalizerErrorCode(new Error("normalizer:http_401")),
    "http_401",
  );
  assert.equal(
    normalizerErrorCode(new Error("upstream detail that must not leak")),
    "aws_normalizer_unavailable",
  );
});

test("タイムアウトを識別する", () => {
  const error = new Error("request aborted");
  error.name = "AbortError";
  assert.equal(normalizerErrorCode(error), "timeout");
});
