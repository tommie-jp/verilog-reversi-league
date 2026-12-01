// Vite の設定。
//   npm run dev        ページだけを Vite で動かす (http://localhost:5173/)。書き換えるとすぐ反映される。
//                      /ws と /api は、別に立てたサーバー (既定 http://127.0.0.1:8765、LIVE_SERVER で変える) へ中継する
//   npm run build:page dist/ にページを作る。サーバー (server/main.ts) はこれを配る
// ページは 3 つ。index.html は手元の対局のライブ。replay.html (順位表の局の再生) と
// action.html (CI で打っている順位表のライブ) は、Pages の live/ に置く。
// Pages はサブパス (/verilog-reversi-league/live/) で配るので、部品へのリンクは相対 (base: "./") にする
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
      },
    },
  },
});
