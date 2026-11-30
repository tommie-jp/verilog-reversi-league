// 打ち直しの受け口 (POST /api/restart)。このサーバーが出したページからの、決まった形の頼みだけを受け付け、
// 頼みのファイルに持ち時間を 1 行書くだけ。対局を止めて打ち直すのは scripts/battle.sh がする。
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import * as core from "./core.ts";

const LOCAL_HOSTS = ["localhost", "127.0.0.1"];
// 打ち直しの頼みの大きさの上限 (バイト)
const MAX_REQUEST_BYTES = 1024;

/** このサーバーが出したページからか。よそのサイトのページからの WebSocket と打ち直しを断るのに使う。 */
export function isLocalPage(request: http.IncomingMessage): boolean {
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

export function handleRestart(request: http.IncomingMessage, response: http.ServerResponse, controlPath: string): void {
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
