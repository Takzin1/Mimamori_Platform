import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import liff from "@line/liff";

test("external login uses the pinned, supported LIFF SDK", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const expected = manifest.dependencies["@line/liff"];
  assert.match(expected, /^\d+\.\d+\.\d+$/);
  assert.equal(liff.getVersion(), expected);
  assert.equal(lock.packages["node_modules/@line/liff"].version, expected);
  const [major, minor] = expected.split(".").map(Number);
  assert.ok(major > 2 || (major === 2 && minor >= 32));
});
