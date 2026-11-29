// league/replay.js (棋譜の再生) の盤の決まりの試験。node --test tests/js/ で動かす。
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { BLACK, WHITE, EMPTY, initialBoard, parseMoves, replay, count } = require("../../league/replay.js");

// test--bot/highest (黒) 対 tommie-jp/01-verilog-legal-min (白)。審判の記録では 49-15、61 手 (58 手目がパス)
const REAL_GAME =
  "e6 f4 g3 g4 g5 h2 c4 d6 d7 c3 f5 b4 a4 h4 h3 a5 a6 c5 b6 c6 b7 e3 h5 f6 e7 d3 b5 g6 f7 h6 f3 e2 b3 a3 " +
  "g2 f1 f2 e1 d2 c1 c2 b2 a2 a7 a8 c7 d8 g7 g8 h7 h1 g1 h8 b8 c8 e8 f8 pass d1 b1 a1";

test("初期局面は d4・e5 が白、e4・d5 が黒", () => {
  const board = initialBoard();
  assert.equal(board[3 * 8 + 3], WHITE); // d4
  assert.equal(board[4 * 8 + 4], WHITE); // e5
  assert.equal(board[3 * 8 + 4], BLACK); // e4
  assert.equal(board[4 * 8 + 3], BLACK); // d5
  assert.deepEqual(count(board), { black: 2, white: 2 });
});

test("黒の f5 で e5 が返る", () => {
  const states = replay(["f5"]);
  const last = states[1];
  assert.equal(last.board[4 * 8 + 5], BLACK); // f5
  assert.equal(last.board[4 * 8 + 4], BLACK); // e5 が返った
  assert.deepEqual(last.flipped, [4 * 8 + 4]);
  assert.equal(last.mover, BLACK);
  assert.deepEqual(count(last.board), { black: 4, white: 1 });
});

test("パスでは盤が変わらず、手番だけが進む", () => {
  const states = replay(["f5", "pass"]);
  assert.deepEqual(states[2].board, states[1].board);
  assert.equal(states[2].pass, true);
  assert.equal(states[2].mover, WHITE);
});

test("本物の 1 局を最後まで打ち直すと、審判の記録と同じ 49-15 になる", () => {
  const states = replay(parseMoves(REAL_GAME));
  assert.equal(states.length, 62);
  assert.deepEqual(count(states[61].board), { black: 49, white: 15 });
  assert.equal(states[61].board.includes(EMPTY), false);
});

test("合法でない手で止まり、そこまでの局面を返す", () => {
  const states = replay(["f5", "a1", "d6"]);
  assert.equal(states.length, 2);
});

test("形の違う手は読まない", () => {
  assert.equal(parseMoves("f5 <img> z9 pass d6"), null);
  assert.deepEqual(parseMoves("f5 pass d6"), ["f5", "pass", "d6"]);
  assert.deepEqual(parseMoves(""), []);
});
