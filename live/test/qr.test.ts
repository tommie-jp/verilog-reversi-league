// このページの QR コード (shared/qrCode.ts) の試験。npm test (node --test) で動かす。
import assert from "node:assert/strict";
import test from "node:test";
import { qrDataUrl } from "../shared/qrCode.ts";

const PAGE = "https://tommie-jp.github.io/verilog-reversi-league/live/replay.html?round=e6c8b40&game=3";

test("QR コードは GIF の data URL になる", () => {
  assert.match(qrDataUrl(PAGE), /^data:image\/gif;base64,[A-Za-z0-9+/]+=*$/);
});

test("URL が違えば、違う QR コードになる", () => {
  assert.notEqual(qrDataUrl(PAGE), qrDataUrl(`${PAGE}x`));
});

test("同じ URL なら、同じ QR コードになる", () => {
  assert.equal(qrDataUrl(PAGE), qrDataUrl(PAGE));
});
