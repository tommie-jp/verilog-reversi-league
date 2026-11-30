#!/usr/bin/env node
// 打っている最中の対局を、ブラウザで見るページのサーバー。scripts/battle.sh が立てる。
//
// 進み具合のファイル (league.run --progress が書く JSON Lines) を見張り、書き足されるたびに、
// 局ごとの様子を WebSocket でブラウザへ押し出す。ページの側は、届いたとおりに盤を描き直すだけ。
//
//   - 手元だけに開く (127.0.0.1)。よそのサイトのページからの WebSocket は断る (Origin を確かめる)
//   - 返すのは決まった道 (/・/style.css・/replay.js・/live_page.js・/ws) だけ。リクエストの道をファイルの名前に使わない
//   - Node の標準のモジュールだけで動く。TypeScript のまま Node (22.18 以上) で実行する。npm install もビルドも要らない
//
// 使い方: node league/live_server.mts <進み具合のファイル> [ポート]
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

const PAGE = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>対局の進み具合</title>
<link rel="stylesheet" href="style.css">
<script src="replay.js" defer></script>
<script src="live_page.js" defer></script>
</head>
<body>
<main class="wrap">
<h2>対局の進み具合</h2>
<p class="meta" id="live-summary">つなぐところ</p>
<p class="note" id="live-status"></p>
<div class="live-grid"></div>
</main>
</body>
</html>
`;

const FILES: Readonly<Record<string, { file: string; type: string }>> = {
  "/style.css": { file: "site.css", type: "text/css; charset=utf-8" },
  "/replay.js": { file: "replay.js", type: "text/javascript; charset=utf-8" },
  "/live_page.js": { file: "live_page.js", type: "text/javascript; charset=utf-8" },
};

/** 進み具合のファイルを追う。書き足された分だけ読み、変わったら onChange(局の並び) を呼ぶ。 */
function follow(progressPath: string, onChange: (games: readonly core.Game[]) => void): NodeJS.Timeout {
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
      // 作り直された (次の対戦が始まった)。頭から読み直す
      offset = 0;
      rest = "";
      events = [];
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
    onChange(core.summarize(events));
  }
  return setInterval(check, WATCH_MS);
}

function isLocalPage(request: http.IncomingMessage): boolean {
  const host = request.headers.host ?? "";
  return LOCAL_HOSTS.includes(host.split(":")[0]) && request.headers.origin === `http://${host}`;
}

/** サーバーを作る。止めるときは、返した stop を呼ぶ (見張りを止め、つながっている相手を切る)。 */
export function createServer(progressPath: string): { server: http.Server; stop: () => void } {
  const sockets = new Set<Socket>();
  let latest = JSON.stringify({ games: [] });

  const server = http.createServer((request, response) => {
    const headers = { "Cache-Control": "no-store" };
    if (request.url === "/") {
      response.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" }).end(PAGE);
      return;
    }
    const url = request.url ?? "";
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

  const timer = follow(progressPath, (games) => {
    latest = JSON.stringify({ games: core.snapshot(games) });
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
  const [progressPath, portText = String(DEFAULT_PORT)] = argv;
  const port = Number(portText);
  if (!progressPath || argv.length > 2 || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("使い方: node league/live_server.mts <進み具合のファイル> [ポート]");
    return 64;
  }
  const { server, stop } = createServer(progressPath);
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
