// 打っている最中の対局を、ブラウザで見るページのサーバー。scripts/battle.sh が立てる。
//
// 進み具合のファイル (league.run --progress が書く JSON Lines) を見張り、書き足されるたびに、
// 局ごとの様子を WebSocket でブラウザへ押し出す。ページ (Vite で作った dist/) の側は、届いたとおりに描き直すだけ。
//
//   - 手元だけに開く (127.0.0.1)。よそのサイトのページからの WebSocket と打ち直しは断る (Origin を確かめる)
//   - 返すのは、dist/ の中のファイル・/ws (WebSocket)・/api/restart (打ち直し) だけ
//   - 打ち直しの頼みのファイル (3 つ目の引数) を渡したときだけ、ページからの打ち直しを受け付ける
//   - Node の標準のモジュールだけで動く。TypeScript のまま Node (22.18 以上) で実行する
//   - 環境変数 LIVE_ALLOWED_ORIGIN (例: https://example.github.io) を付けると、そのオリジンのページからの
//     WebSocket も受ける。CI の順位表 (league.yml) が、トンネルごしに Pages のライブのページへ見せるのに使う。
//     受けるのは WebSocket (読むだけ) で、打ち直しは受けない
//
// 使い方: node server/main.ts <進み具合のファイル> [ポート] [打ち直しの頼みのファイル]
//   先に npm run build:page で dist/ を作っておく (scripts/battle.sh は自分で作る)
import http from "node:http";
import type { Socket } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Message } from "../shared/progress.ts";
import * as core from "./core.ts";
import { hostInfo } from "./host.ts";
import { handleRestart, isLocalPage } from "./restart.ts";
import { loadStaticSite } from "./static.ts";
import { follow } from "./watch.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST = path.join(HERE, "..", "dist");
const DEFAULT_PORT = 8765;
const BIND_ADDRESS = "127.0.0.1";

export interface ServerOptions {
  // 打ち直しの頼みのファイル。null なら打ち直しを受け付けない
  readonly controlPath?: string | null;
  // 配るページの置き場所 (Vite の出力)
  readonly distDir?: string;
  // このサーバーが出したページのほかに、WebSocket を受けるオリジン (例: https://example.github.io)。null なら受けない
  readonly allowedOrigin?: string | null;
}

// LIVE_ALLOWED_ORIGIN に受け付ける形 (https のオリジンだけ)
const ORIGIN_PATTERN = /^https:\/\/[a-z0-9.-]+$/;

/**
 * サーバーを作る。止めるときは、返した stop を呼ぶ (見張りを止め、つながっている相手を切る)。
 * ページ (dist/index.html) がまだ無ければ、ページの道には 503 を返す (WebSocket と打ち直しは動く)。
 */
export function createServer(progressPath: string, options: ServerOptions = {}): { server: http.Server; stop: () => void } {
  const controlPath = options.controlPath ?? null;
  const allowedOrigin = options.allowedOrigin ?? null;
  const site = loadStaticSite(options.distDir ?? DEFAULT_DIST);
  const sockets = new Set<Socket>();
  const host = hostInfo();
  const toMessage = (events: readonly core.ProgressEvent[]): Message => ({
    ...core.message(events),
    canRestart: controlPath !== null,
    maxThinkSeconds: core.MAX_THINK_SECONDS,
    pageHash: site?.pageHash ?? "",
    host,
  });
  let latest = JSON.stringify(toMessage([]));

  const server = http.createServer((request, response) => {
    const url = request.url ?? "/";
    if (url === "/api/restart") {
      // 頼みのファイルを渡さずに立てたサーバーは、打ち直しを受け付けない
      if (controlPath === null) response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found\n");
      else handleRestart(request, response, controlPath);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" }).end("method not allowed\n");
      return;
    }
    if (site === null) {
      response
        .writeHead(503, { "Content-Type": "text/plain; charset=utf-8" })
        .end("ページがまだできていません。live/ で npm run build:page を実行してください\n");
      return;
    }
    if (!site.serve(url, response)) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found\n");
    }
  });

  server.on("upgrade", (request: http.IncomingMessage, socket: Socket) => {
    const key = request.headers["sec-websocket-key"];
    const fromAllowed = allowedOrigin !== null && request.headers.origin === allowedOrigin;
    if (request.url !== "/ws" || !key || !(isLocalPage(request) || fromAllowed)) {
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
    latest = JSON.stringify(toMessage(events));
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
    console.error("使い方: node server/main.ts <進み具合のファイル> [ポート] [打ち直しの頼みのファイル]");
    return 64;
  }
  const allowedOrigin = process.env.LIVE_ALLOWED_ORIGIN || null;
  if (allowedOrigin !== null && !ORIGIN_PATTERN.test(allowedOrigin)) {
    console.error(`エラー: LIVE_ALLOWED_ORIGIN の形が違う (https のオリジンを渡す): ${allowedOrigin}`);
    return 64;
  }
  const { server, stop } = createServer(progressPath, { controlPath: controlPath ?? null, allowedOrigin });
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
