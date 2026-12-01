// ライブのページの対戦表 (shared/liveMatrix.ts) の試験。npm test (node --test) で動かす。
import assert from "node:assert/strict";
import test from "node:test";
import { buildMatrix, matrixPlayers, mood } from "../shared/liveMatrix.ts";
import type { Game } from "../shared/progress.ts";

function game(black: string, white: string, change: Partial<Game> = {}): Game {
  return {
    black,
    white,
    state: "waiting",
    number: 0,
    moves: [],
    blackDiscs: 2,
    whiteDiscs: 2,
    depths: { black: null, white: null },
    winner: "",
    reason: "",
    startedAt: null,
    firstMoveAt: null,
    lastMoveAt: null,
    endedAt: null,
    toMove: null,
    turnStartedAt: null,
    realSeconds: 0,
    simSeconds: 0,
    ...change,
  };
}

test("CPU は局の並びで初めて出た順、参考の相手は後ろに名前の順で並ぶ", () => {
  const games = [game("a/x", "ref/random"), game("b/y", "a/x"), game("b/y", "ref/greedy")];
  assert.deepEqual(matrixPlayers(games), ["a/x", "b/y", "ref/greedy", "ref/random"]);
});

test("打ち終わった局は、行の CPU から見た勝-敗-分になる", () => {
  const games = [
    game("a/x", "b/y", { state: "finished", winner: "black" }),
    game("b/y", "a/x", { state: "finished", winner: "draw" }),
  ];
  const matrix = buildMatrix(games);
  assert.deepEqual(matrix.cells[0][1], { wins: 1, losses: 0, draws: 1, finished: 2, live: [] });
  assert.deepEqual(matrix.cells[1][0], { wins: 0, losses: 1, draws: 1, finished: 2, live: [] });
  assert.equal(matrix.cells[0][0], null);
  assert.equal(mood(matrix.cells[0][1]!), "win");
  assert.equal(mood(matrix.cells[1][0]!), "loss");
});

test("打っている局は石の数と、行の CPU が黒かを持つ。待っている局は数えない", () => {
  const games = [
    game("a/x", "b/y", { state: "playing", blackDiscs: 12, whiteDiscs: 8 }),
    game("b/y", "a/x"),
  ];
  const matrix = buildMatrix(games);
  assert.deepEqual(matrix.cells[0][1], {
    wins: 0,
    losses: 0,
    draws: 0,
    finished: 0,
    live: [{ black: 12, white: 8, isRowBlack: true }],
  });
  assert.deepEqual(matrix.cells[1][0]!.live, [{ black: 12, white: 8, isRowBlack: false }]);
});

test("組んでいない CPU どうしの升は null。参考の相手は欄にだけ出る", () => {
  const matrix = buildMatrix([game("a/x", "ref/random"), game("b/y", "ref/random")]);
  assert.deepEqual(matrix.players, ["a/x", "b/y", "ref/random"]);
  assert.deepEqual(matrix.rows, ["a/x", "b/y"]);
  assert.equal(matrix.cells.length, 2);
  assert.equal(matrix.cells[0][1], null);
  assert.notEqual(matrix.cells[0][2], null);
});
