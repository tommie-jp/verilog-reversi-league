// Vite の設定。
//   npm run dev        ページだけを Vite で動かす (http://localhost:5173/)。書き換えるとすぐ反映される。
//                      /ws と /api は、別に立てたサーバー (既定 http://127.0.0.1:8765、LIVE_SERVER で変える) へ中継する
//   npm run build:page dist/ にページを作る。サーバー (server/main.ts) はこれを配る
// ページは 3 つ。index.html は手元の対局のライブ。replay.html (Pages の盤のページ。順位表の局の再生と、
// CI で打っている順位表のライブ) と action.html (前のライブの URL を replay.html?live へ移すだけ) は、Pages の live/ に置く。
// Pages はサブパス (/verilog-reversi-league/live/) で配るので、部品へのリンクは相対 (base: "./") にする。
// もう 1 つの入口 src/siteHeader.ts は、順位表のサイト (成績のページと回ごとのページ) のヘッダーの「QR」を動かす。
// サイトのページは Vite を通さずに Python (league/site.py) が作るので、名前を決めて assets/site-header.js に出す
import path from "node:path";
import { defineConfig } from "vite";

const SERVER = process.env.LIVE_SERVER ?? "http://127.0.0.1:8765";
const LEAGUE_DIR = path.resolve(import.meta.dirname, "..", "league");

export default defineConfig({
  base: "./",
  server: {
    // 盤の決まり (league/replay.js) と見た目 (league/site.css) は、順位表のサイトと同じものを読む
    fs: { allow: [import.meta.dirname, LEAGUE_DIR] },
    proxy: {
      "/api": SERVER,
      "/ws": { target: SERVER.replace(/^http/, "ws"), ws: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        index: path.resolve(import.meta.dirname, "index.html"),
        replay: path.resolve(import.meta.dirname, "replay.html"),
        action: path.resolve(import.meta.dirname, "action.html"),
        "site-header": path.resolve(import.meta.dirname, "src", "siteHeader.ts"),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === "site-header" ? "assets/site-header.js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
