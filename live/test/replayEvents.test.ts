// Pages の再生のページの決まり (shared/replayEvents.ts と src/replayClock.ts) の試験。npm test (node --test) で動かす。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { message } from "../shared/progressCore.ts";
import {
  atOriginalPace,
  guessThinkSeconds,
  moveSeconds,
  parseHistory,
  pickRound,
  replayEvents,
  ReplayError,
  UNTIMED_MOVE_SECONDS,
  type ReplayGame,
} from "../shared/replayEvents.ts";
import { cutoff, paused, position, resumed, started, withSpeed } from "../src/replayClock.ts";

// 盤の決まりは、順位表のサイトと同じ league/replay.js を使う
const rules = createRequire(import.meta.url)("../../league/replay.js") as {
  replay(moves: readonly string[]): { board: number[] }[];
  count(board: readonly number[]): { black: number; white: number };
};
const counter = (moves: readonly string[]) => rules.replay(moves).slice(1).map((state) => rules.count(state.board));

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const BASE = 1_796_130_000;

function rawGame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    black: "alice/a",
    white: "ref/greedy",
    winner: "black",
    reason: "normal",
    detail: "",
    black_discs: 5,
    white_discs: 0,
    plies: 3,
    moves: ["f5", "d6", "c3"],
    times_us: [2_000_000, null, 500_000],
    depths: [3, null, 4],
    ...overrides,
  };
}

function history(games: unknown[] = [rawGame()]): unknown {
  return {
    version: 1,
    rounds: [
      { commit: COMMIT_B, date: "2026-12-01T13:37:00Z", results: { version: 4, games } },
      { commit: COMMIT_A, date: "2026-11-30T09:38:00Z", results: { version: 4, games } },
    ],
  };
}

function oneGame(overrides: Record<string, unknown> = {}): ReplayGame {
  return parseHistory(history([rawGame(overrides)]))[0].games[0];
}

const TIMING = { base: BASE, speed: 1, thinkSeconds: 2, limitSeconds: 60 };

test("履歴の局を、再生に使う形にする", () => {
  // Act
  const game = oneGame();

  // Assert
  assert.deepEqual(game, {
    black: "alice/a",
    white: "ref/greedy",
    winner: "black",
    reason: "normal",
    blackDiscs: 5,
    whiteDiscs: 0,
    moves: ["f5", "d6", "c3"],
    timesUs: [2_000_000, null, 500_000],
    depths: [3, null, 4],
  });
});

test("考えた時間と読みの深さの無い古い回も読める", () => {
  const raw = rawGame();
  delete raw.times_us;
  delete raw.depths;

  const old = parseHistory(history([raw]))[0].games[0];

  assert.equal(old.timesUs, null);
  assert.equal(old.depths, null);
});

test("形の違う局のある回は、再生できないので飛ばす", () => {
  const bad: [string, unknown][] = [
    ["手の形でない手", history([rawGame({ moves: ["f5", "<img>", "c3"] })])],
    ["手数と合わない times_us", history([rawGame({ times_us: [1] })])],
    ["負の考えた時間", history([rawGame({ times_us: [-1, null, 0] })])],
    ["勝ち負けの形が違う", history([rawGame({ winner: "alice" })])],
    ["名前が文字でない", history([rawGame({ black: 1 })])],
    ["長すぎる棋譜", history([rawGame({ moves: new Array(129).fill("pass"), times_us: new Array(129).fill(null), depths: new Array(129).fill(null) })])],
    ["commit の形が違う", { rounds: [{ commit: "main", date: "x", results: { games: [] } }] }],
  ];
  for (const [label, data] of bad) {
    assert.deepEqual(parseHistory(data), [], label);
  }
});

test("棋譜を記録していない古い回は飛ばし、新しい回は使う", () => {
  const old = rawGame();
  delete old.moves;
  const data = {
    rounds: [
      { commit: COMMIT_B, date: "2026-12-01T13:37:00Z", results: { games: [rawGame()] } },
      { commit: COMMIT_A, date: "2026-11-01T00:00:00Z", results: { games: [old] } },
    ],
  };

  const rounds = parseHistory(data);

  assert.deepEqual(rounds.map((round) => round.commit), [COMMIT_B]);
});

test("履歴そのものの形が違えば ReplayError で断る", () => {
  assert.throws(() => parseHistory({ version: 1 }), ReplayError);
  assert.throws(() => parseHistory(null), ReplayError);
});

test("回は commit の頭で選び、省けば一番新しい回にする", () => {
  const rounds = parseHistory(history());

  assert.equal(pickRound(rounds, "aaaaaaa")?.commit, COMMIT_A);
  assert.equal(pickRound(rounds, null)?.commit, COMMIT_B);
  assert.equal(pickRound([], null), null);
});

test("指定した回が無ければ、別の回に戻さず null にする", () => {
  const rounds = parseHistory(history());

  assert.equal(pickRound(rounds, "cccccccc"), null);
  assert.equal(pickRound(rounds, "aaa"), null); // 短すぎる頭は使わない
  assert.equal(pickRound(rounds, "<script>"), null);
});

test("行は pairs・start・手ごとの move・end の順で、手の時刻は考えた時間の積み上げ", () => {
  // Act
  const events = replayEvents([oneGame()], TIMING, counter);

  // Assert
  assert.deepEqual(
    events.map((event) => [event.event, event.at]),
    [
      ["pairs", BASE],
      ["start", BASE],
      ["move", BASE + 2],
      ["move", BASE + 2 + UNTIMED_MOVE_SECONDS],
      ["move", BASE + 2 + UNTIMED_MOVE_SECONDS + 0.5],
      ["end", BASE + 2 + UNTIMED_MOVE_SECONDS + 0.5],
    ],
  );
  assert.deepEqual(events[0].pairs, [["alice/a", "ref/greedy"]]);
  assert.equal(events[0].think_seconds, 2);
});

test("move の行の石の数は盤の決まりで数え、色は黒から交互、考えた時間と深さは元のまま", () => {
  const moves = replayEvents([oneGame()], TIMING, counter).filter((event) => event.event === "move");

  assert.deepEqual(
    moves.map((event) => [event.color, event.move, event.black_discs, event.white_discs, event.depth, event.time_us]),
    [
      ["black", "f5", 4, 1, 3, 2_000_000],
      ["white", "d6", 3, 3, null, null],
      ["black", "c3", 5, 2, 4, 500_000],
    ],
  );
});

test("速さを 4 倍にすると、手の時刻の間が 4 分の 1 になる", () => {
  const events = replayEvents([oneGame()], { ...TIMING, speed: 4 }, counter);

  assert.equal(events[2].at, BASE + 0.5);
  assert.equal(events.at(-1)?.at, BASE + (2 + UNTIMED_MOVE_SECONDS + 0.5) / 4);
});

test("全部の行をライブのページと同じ組み立てに通すと、終わった局になる", () => {
  // Act
  const { games, settings } = message(replayEvents([oneGame()], TIMING, counter));

  // Assert
  assert.equal(games.length, 1);
  assert.equal(games[0].state, "finished");
  assert.equal(games[0].winner, "black");
  assert.deepEqual(games[0].moves, ["f5", "d6", "c3"]);
  assert.deepEqual([games[0].blackDiscs, games[0].whiteDiscs], [5, 0]);
  assert.deepEqual(settings, { thinkSeconds: 2, limitSeconds: 60 });
});

test("途中までの行なら、その手まで進んだ対局中の局になる", () => {
  const events = replayEvents([oneGame()], TIMING, counter);

  const { games } = message(events.filter((event) => event.at <= BASE + 2));

  assert.equal(games[0].state, "playing");
  assert.equal(games[0].number, 1);
  assert.equal(games[0].toMove, "white");
});

test("複数の局は同時に始まり、行は時刻の順に並ぶ", () => {
  const slow = oneGame({ times_us: [5_000_000, 5_000_000, 5_000_000] });
  const events = replayEvents([slow, oneGame()], TIMING, counter);

  const times = events.map((event) => event.at);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  assert.deepEqual(
    events.filter((event) => event.event === "start").map((event) => event.at),
    [BASE, BASE],
  );
});

test("考えた時間が 0 の手も、少し間を空ける", () => {
  assert.ok(moveSeconds(0) > 0);
  assert.equal(moveSeconds(null), UNTIMED_MOVE_SECONDS);
  assert.equal(moveSeconds(1_500_000), 1.5);
});

test("持ち時間の目安は、一番長く考えた手の秒数を整数の秒に丸めたもの (1 秒より短ければ 1 秒)", () => {
  assert.equal(guessThinkSeconds([oneGame({ times_us: [300_000, null, 100_000] })]), 1);
  assert.equal(guessThinkSeconds([oneGame({ times_us: [1_040_000, null, 400_000] })]), 1);
  assert.equal(guessThinkSeconds([oneGame({ times_us: [10_100_000, null, 400_000] })]), 10);
  assert.equal(guessThinkSeconds([oneGame()]), 2);
  assert.equal(guessThinkSeconds([oneGame({ times_us: [null, null, null] })]), null);
});

test("時計: 動いていれば実時間 × 速さで進み、止めればそこで止まる", () => {
  const clock = started(BASE, 4);

  assert.equal(position(clock, BASE + 10), 40);
  const stopped = paused(clock, BASE + 10);
  assert.equal(position(stopped, BASE + 100), 40);
  assert.equal(cutoff(stopped, BASE + 100), BASE + 10);
});

test("時計: 止めた所から動かすと、そこから続ける", () => {
  const stopped = paused(started(BASE, 1), BASE + 10);

  const moving = resumed(stopped, BASE + 50);

  assert.equal(moving.pausedAt, null);
  assert.equal(position(moving, BASE + 50), 10);
  assert.equal(position(moving, BASE + 55), 15);
});

test("時計: 速さを変えても、いまの所は変わらない", () => {
  const clock = started(BASE, 1);

  const faster = withSpeed(clock, BASE + 10, 16);

  assert.equal(position(faster, BASE + 10), 10);
  assert.equal(position(faster, BASE + 11), 26);
  assert.equal(cutoff(faster, BASE + 10), faster.base + 10 / 16);
});

test("速さを上げて再生しても、終わった局の対戦時間は元の長さで出す", () => {
  const { games } = message(replayEvents([oneGame()], { ...TIMING, speed: 4 }, counter));

  const shown = atOriginalPace(games, 4);

  const whole = 2 + UNTIMED_MOVE_SECONDS + 0.5;
  assert.ok(Math.abs((shown[0].duration ?? 0) - whole) < 1e-6);
  assert.ok(Math.abs((shown[0].endedAt ?? 0) - (BASE + whole)) < 1e-6);
  assert.equal(games[0].duration !== null && games[0].duration < whole, true); // 元の並びは変えない
});
