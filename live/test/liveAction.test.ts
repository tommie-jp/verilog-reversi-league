// Pages のライブのページの決まり (shared/liveAction.ts) の試験。npm test (node --test) で動かす。
import assert from "node:assert/strict";
import test from "node:test";
import { parseCurrent, parseLiveMessage } from "../shared/liveAction.ts";
import { message } from "../shared/progressCore.ts";

const AT = 1_796_130_000;

/** 本物のサーバーが送るのと同じ形の中身 (1 局目が 1 手進んだところ)。 */
function serverMessage(): Record<string, unknown> {
  const progress = message([
    { event: "pairs", pairs: [["alice/a", "bob/b"], ["bob/b", "alice/a"]], think_seconds: 1, limit_seconds: 60, at: AT },
    { event: "start", game: 0, at: AT },
    { event: "move", game: 0, number: 1, color: "black", move: "f5", black_discs: 4, white_discs: 1, depth: 7, time_us: 900_000, at: AT + 1 },
  ]);
  return {
    ...progress,
    canRestart: false,
    maxThinkSeconds: 79,
    pageHash: "",
    host: { name: "runner", cpu: "AMD EPYC", cores: 4, bogomips: 4890.8, memoryBytes: 16 * 2 ** 30, os: "Linux" },
  };
}

function withGame(change: Record<string, unknown>): string {
  const data = serverMessage();
  const games = data.games as Record<string, unknown>[];
  return JSON.stringify({ ...data, games: [{ ...games[0], ...change }, games[1]] });
}

test("current.json のトンネルの URL を、WebSocket の URL にする", () => {
  const target = parseCurrent({ url: "https://some-nice-words.trycloudflare.com", run: 46676311378 });

  assert.deepEqual(target, { socketUrl: "wss://some-nice-words.trycloudflare.com/ws", run: 46676311378 });
});

test("対局していないとき (url が null) は null", () => {
  assert.equal(parseCurrent({ url: null, run: null }), null);
});

test("クイックトンネルでない URL や、形の違う current.json は受け付けない", () => {
  const bad: unknown[] = [
    { url: "https://evil.example", run: 1 },
    { url: "http://some-words.trycloudflare.com", run: 1 },
    { url: "https://some-words.trycloudflare.com/path", run: 1 },
    { url: "https://a.b.trycloudflare.com", run: 1 },
    { url: "https://some-words.trycloudflare.com.evil.example", run: 1 },
    { url: "https://some-words.trycloudflare.com", run: "1" },
    { url: "https://some-words.trycloudflare.com", run: 0 },
    { url: "https://some-words.trycloudflare.com" },
    null,
    [],
    "https://some-words.trycloudflare.com",
  ];
  for (const data of bad) assert.equal(parseCurrent(data), null, JSON.stringify(data));
});

test("本物のサーバーの中身は、そのまま通る", () => {
  const data = serverMessage();

  const parsed = parseLiveMessage(JSON.stringify(data));

  assert.deepEqual(parsed?.games, data.games);
  assert.deepEqual(parsed?.settings, { thinkSeconds: 1, limitSeconds: 60 });
  assert.equal(parsed?.host?.cpu, "AMD EPYC");
});

test("知らない項目は捨てる", () => {
  const parsed = parseLiveMessage(withGame({ extra: "<script>" }));

  assert.ok(parsed);
  assert.equal("extra" in parsed.games[0], false);
});

test("形の違う局が 1 つでもあれば、その知らせは捨てる", () => {
  const bad: [string, Record<string, unknown>][] = [
    ["手の形でない手", { moves: ["<img>"] }],
    ["長すぎる棋譜", { moves: new Array(129).fill("pass") }],
    ["文字でない名前", { black: { toString: "x" } }],
    ["長すぎる名前", { white: "x".repeat(101) }],
    ["知らない状態", { state: "hacked" }],
    ["石の数が多すぎる", { blackDiscs: 65 }],
    ["数でない時刻", { startedAt: "now" }],
    ["無限大の比", { realPerSim: null, simSeconds: Number.POSITIVE_INFINITY }],
    ["知らない勝ち", { winner: "alice" }],
    ["知らない手番", { toMove: "red" }],
    ["深さが object でない", { depths: null }],
  ];
  for (const [label, change] of bad) assert.equal(parseLiveMessage(withGame(change)), null, label);
});

test("JSON でない文字や、games の無い中身は捨てる", () => {
  assert.equal(parseLiveMessage("{broken"), null);
  assert.equal(parseLiveMessage("null"), null);
  assert.equal(parseLiveMessage(JSON.stringify({ settings: {} })), null);
  assert.equal(parseLiveMessage(JSON.stringify({ games: new Array(2001).fill({}) })), null);
});

test("PC の情報や持ち時間の形が違っても、局は描ける (飾りは出さない)", () => {
  const data = { ...serverMessage(), host: { name: 1 }, settings: "x" };

  const parsed = parseLiveMessage(JSON.stringify(data));

  assert.equal(parsed?.host, null);
  assert.deepEqual(parsed?.settings, { thinkSeconds: null, limitSeconds: null });
  assert.equal(parsed?.games.length, 2);
});
