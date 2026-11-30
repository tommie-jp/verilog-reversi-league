#!/usr/bin/env node
// 打っている最中の対局を、ブラウザで見るページのサーバー。scripts/battle.sh が立てる。
//
// 進み具合のファイル (league.run --progress が書く JSON Lines) を見張り、書き足されるたびに、
// 局ごとの様子を WebSocket でブラウザへ押し出す。ページの側は、届いたとおりに盤を描き直すだけ。
//
//   - 手元だけに開く (127.0.0.1)。よそのサイトのページからの WebSocket は断る (Origin を確かめる)
//   - 返すのは決まった道 (/・/style.css・/replay.js・/live_page.js・/ws・/api/restart) だけ。リクエストの道をファイルの名前に使わない
//   - 打ち直しの頼み (POST /api/restart、{"think": 60} か {"think": "ci"}) は、このサーバーが出したページからだけ受け付け、
//     頼みのファイル (3 つ目の引数) に持ち時間を 1 行書くだけ。対局を止めて打ち直すのは scripts/battle.sh がする。
//     頼みのファイルを渡さなければ、打ち直しは受け付けない
//   - Node の標準のモジュールだけで動く。TypeScript のまま Node (22.18 以上) で実行する。npm install もビルドも要らない
//
// 使い方: node league/live_server.mts <進み具合のファイル> [ポート] [打ち直しの頼みのファイル]
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "./live_core.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_PORT = 8765;
const BIND_ADDRESS = "127.0.0.1";
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];
// 進み具合のファイルに書き足しが無いかを見に行く間隔
const WATCH_MS = 300;
// 打ち直しの頼みの大きさの上限 (バイト)
const MAX_REQUEST_BYTES = 1024;

const PAGE = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="live-version" content="__VERSION__">
<title>対局の進み具合</title>
<link rel="stylesheet" href="style.css">
<script src="replay.js" defer></script>
<script src="live_page.js" defer></script>
</head>
<body>
<main class="wrap">
<h2>対局の進み具合 <span class="live-version">ver__DISPLAY_VERSION__</span></h2>
<p class="meta" id="live-summary">つなぐところ</p>
<p class="note" id="live-status"></p>
<p><button type="button" class="live-sound" id="live-sound" aria-pressed="false">🔇 音を出す</button></p>
<form class="live-control" id="live-control" hidden>
<label>1 手の持ち時間 <input type="number" id="live-think" min="1" step="1" required> 秒</label>
<label><input type="checkbox" id="live-think-ci"> CPU の設定のまま (CI と同じ)</label>
<button type="submit" class="live-reset">リセットして打ち直す</button>
<span class="note" id="live-control-status" role="status"></span>
</form>
<div class="live-grid"></div>
</main>
<dialog class="live-dialog" id="live-dialog">
<form method="dialog">
<h3>すべての局を打ち直しますか?</h3>
<p id="live-dialog-text"></p>
<p class="note">いま打っている局は止まり、結果は残らない。CPU を作り直すので、始まるまで数十秒かかる。</p>
<div class="live-dialog-buttons">
<button value="cancel" autofocus>やめる</button>
<button value="confirm" class="live-reset">打ち直す</button>
</div>
</form>
</dialog>
</body>
</html>
`;

// 人が見る版 (ページの見出しの横に出す)。ページ・サーバー・部品を変えて出すたびに、最後の数字を 1 つ増やす
const DISPLAY_VERSION_FILE = "live_version.txt";
const DISPLAY_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** 人が見る版を読む。形が違えば "?" にする (ページは出す)。 */
function displayVersion(): string {
  try {
    const text = fs.readFileSync(path.join(HERE, DISPLAY_VERSION_FILE), "utf8").trim();
    return DISPLAY_VERSION_PATTERN.test(text) ? text : "?";
  } catch {
    return "?";
  }
}

/**
 * ページの版。ページと部品 (CSS・JavaScript) の中身から作る。開いたままのページは、WebSocket でつなぎ直しても
 * HTML と JavaScript は古いまま (新しい欄が出ない) なので、ページに埋めた版とサーバーの版が違えば、ページが自分で読み直す。
 */
function pageVersion(): string {
  const hash = crypto.createHash("sha1").update(PAGE);
  for (const entry of Object.values(FILES)) hash.update(fs.readFileSync(path.join(HERE, entry.file)));
  hash.update(displayVersion());
  return hash.digest("hex").slice(0, 12);
}

const FILES: Readonly<Record<string, { file: string; type: string }>> = {
  "/style.css": { file: "site.css", type: "text/css; charset=utf-8" },
  "/replay.js": { file: "replay.js", type: "text/javascript; charset=utf-8" },
  "/live_page.js": { file: "live_page.js", type: "text/javascript; charset=utf-8" },
};

/** 進み具合のファイルを追う。書き足された分だけ読み、変わったら onChange(ここまでの行) を呼ぶ。 */
function follow(progressPath: string, onChange: (events: readonly core.ProgressEvent[]) => void): NodeJS.Timeout {
  let offset = 0;
  let rest = "";
  let events: core.ProgressEvent[] = [];
  function check(): void {
    let size: number;
    try {
      size = fs.statSync(progressPath).size;
    } catch {
      size = 0; // まだ無い
    }
    if (size < offset) {
      // 作り直された (打ち直した・次の対戦が始まった)。頭から読み直し、ページにも空になったことを知らせる
      offset = 0;
      rest = "";
      events = [];
      onChange(events);
    }
    if (size === offset) return;
    const buffer = Buffer.alloc(size - offset);
    const file = fs.openSync(progressPath, "r");
    try {
      fs.readSync(file, buffer, 0, buffer.length, offset);
    } finally {
      fs.closeSync(file);
    }
    offset = size;
    const split = core.splitLines(rest + buffer.toString("utf8"));
    rest = split.rest;
    events = [...events, ...split.events];
    onChange(events);
  }
  return setInterval(check, WATCH_MS);
}

function isLocalPage(request: http.IncomingMessage): boolean {
  const host = request.headers.host ?? "";
  return LOCAL_HOSTS.includes(host.split(":")[0]) && request.headers.origin === `http://${host}`;
}

/** 打ち直しの頼みを、頼みのファイルに書く。読みかけが見えないよう、別の名前で書いてから置き換える。 */
function writeRestart(controlPath: string, think: core.Think): void {
  const temporary = `${controlPath}.tmp`;
  fs.mkdirSync(path.dirname(controlPath), { recursive: true });
  fs.writeFileSync(temporary, `${think}\n`);
  fs.renameSync(temporary, controlPath);
}

function sendJson(response: http.ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

/** POST /api/restart。このサーバーが出したページからの、決まった形の頼みだけを受け付ける。 */
function handleRestart(request: http.IncomingMessage, response: http.ServerResponse, controlPath: string): void {
  if (request.method !== "POST") {
    sendJson(response, 405, { ok: false, error: "POST で送ってください" });
    return;
  }
  if (!isLocalPage(request)) {
    sendJson(response, 403, { ok: false, error: "このページの外からは打ち直せません" });
    return;
  }
  if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
    sendJson(response, 415, { ok: false, error: "JSON で送ってください" });
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) {
      sendJson(response, 413, { ok: false, error: "頼みが大きすぎます" });
      request.destroy();
      return;
    }
    chunks.push(chunk);
  });
  request.on("end", () => {
    if (size > MAX_REQUEST_BYTES) return;
    const think = core.parseRestart(Buffer.concat(chunks).toString("utf8"));
    if (think === null) {
      sendJson(response, 400, { ok: false, error: `持ち時間は 1〜${core.MAX_THINK_SECONDS} 秒か ci にしてください` });
      return;
    }
    try {
      writeRestart(controlPath, think);
    } catch (error) {
      console.error(`エラー: 打ち直しの頼みを書けません: ${(error as Error).message}`);
      sendJson(response, 500, { ok: false, error: "打ち直しの頼みを書けませんでした" });
      return;
    }
    sendJson(response, 202, { ok: true, think });
  });
}

/**
 * サーバーを作る。止めるときは、返した stop を呼ぶ (見張りを止め、つながっている相手を切る)。
 * controlPath (打ち直しの頼みのファイル) を渡したときだけ、ページからの打ち直しを受け付ける。
 */
export function createServer(
  progressPath: string,
  controlPath: string | null = null,
): { server: http.Server; stop: () => void } {
  const sockets = new Set<Socket>();
  // ページに、打ち直しを受け付けるかと、持ち時間の上限も知らせる
  const version = pageVersion();
  const shownVersion = displayVersion();
  const extra = { canRestart: controlPath !== null, maxThinkSeconds: core.MAX_THINK_SECONDS, version };
  let latest = JSON.stringify({ ...core.message([]), ...extra });

  const server = http.createServer((request, response) => {
    const headers = { "Cache-Control": "no-store" };
    if (request.url === "/") {
      response
        .writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" })
        .end(PAGE.replace("__VERSION__", version).replace("__DISPLAY_VERSION__", shownVersion));
      return;
    }
    const url = request.url ?? "";
    if (url === "/api/restart" && controlPath !== null) {
      handleRestart(request, response, controlPath);
      return;
    }
    const entry = Object.hasOwn(FILES, url) ? FILES[url] : null;
    if (entry === null) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found\n");
      return;
    }
    response
      .writeHead(200, { ...headers, "Content-Type": entry.type })
      .end(fs.readFileSync(path.join(HERE, entry.file)));
  });

  server.on("upgrade", (request: http.IncomingMessage, socket: Socket) => {
    const key = request.headers["sec-websocket-key"];
    if (request.url !== "/ws" || !key || !isLocalPage(request)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${core.acceptKey(key)}\r\n\r\n`,
    );
    socket.write(core.textFrame(latest));
    sockets.add(socket);
    const drop = (): void => {
      sockets.delete(socket);
    };
    socket.on("data", (data: Buffer) => {
      if (core.isCloseFrame(data)) socket.end();
    });
    socket.on("close", drop);
    socket.on("error", drop);
  });

  const timer = follow(progressPath, (events) => {
    latest = JSON.stringify({ ...core.message(events), ...extra });
    const frame = core.textFrame(latest);
    for (const socket of sockets) socket.write(frame);
  });
  function stop(): void {
    clearInterval(timer);
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    server.close();
  }
  return { server, stop };
}

function main(argv: readonly string[]): number {
  const [progressPath, portText = String(DEFAULT_PORT), controlPath] = argv;
  const port = Number(portText);
  if (!progressPath || argv.length > 3 || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("使い方: node league/live_server.mts <進み具合のファイル> [ポート] [打ち直しの頼みのファイル]");
    return 64;
  }
  const { server, stop } = createServer(progressPath, controlPath ?? null);
  server.on("error", (error: Error) => {
    console.error(`エラー: ポート ${port} でサーバーを立てられません: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, BIND_ADDRESS, () => {
    console.error(`進み具合のページ: http://localhost:${port}/`);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      stop();
      process.exit(0);
    });
  }
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = main(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
