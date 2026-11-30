// 進み具合のページの、名前を GitHub のページへのリンクにする所 (src/links.ts) の試験。npm test (node --test) で動かす。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { playerParts, REPO_URL } from "../src/links.ts";

const TREE = `${REPO_URL}/tree/main`;
const BLOB = `${REPO_URL}/blob/main`;

test("リポジトリは GitHub の tommie-jp/verilog-reversi-league", () => {
  assert.equal(REPO_URL, "https://github.com/tommie-jp/verilog-reversi-league");
});

test("投稿の CPU は、ID を GitHub のプロフィールへ、CPU 名を entries/ の置き場所へつなぐ", () => {
  // Act
  const parts = playerParts("tommie-jp/04-verilog-alpha-beta");

  // Assert
  assert.deepEqual(parts, [
    { text: "tommie-jp", href: "https://github.com/tommie-jp" },
    { text: "/", href: null },
    { text: "04-verilog-alpha-beta", href: `${TREE}/entries/tommie-jp/04-verilog-alpha-beta` },
  ]);
});

test("管理者用の ID (連続したハイフンを含む) は GitHub のユーザーではないので、ID はリンクにしない", () => {
  const parts = playerParts("test--bot/highest");

  assert.deepEqual(parts, [
    { text: "test--bot", href: null },
    { text: "/", href: null },
    { text: "highest", href: `${TREE}/entries/test--bot/highest` },
  ]);
});

test("参考の相手は、ref を置き場所へ、名前をその相手のプログラムへつなぐ", () => {
  assert.deepEqual(playerParts("ref/greedy"), [
    { text: "ref", href: `${TREE}/league/opponents` },
    { text: "/", href: null },
    { text: "greedy", href: `${BLOB}/league/opponents/greedy_player.py` },
  ]);
  assert.deepEqual(playerParts("ref/random")[2], { text: "random", href: `${BLOB}/league/opponents/random_player.py` });
});

test("知らない参考の相手は、名前をリンクにしない", () => {
  assert.deepEqual(playerParts("ref/unknown")[2], { text: "unknown", href: null });
});

test("ID と CPU 名の決まりに合わない名前は、リンクにせず文字だけにする", () => {
  for (const name of ["", "alone", "a/b/c", "-bad/cpu", "alice/bad name", "alice/../x", "alice/cpu?x=1"]) {
    assert.deepEqual(playerParts(name), [{ text: name, href: null }], name);
  }
});

test("ページの見出しは、同じリポジトリへのリンクになっている", () => {
  const html = fs.readFileSync(path.resolve(import.meta.dirname, "..", "index.html"), "utf8");

  assert.match(html, new RegExp(`<h1 class="live-title"><a href="${REPO_URL}"[^>]*>Verilog Reversi League</a>`));
});
