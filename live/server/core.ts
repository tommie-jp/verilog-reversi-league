// 進み具合のページのサーバー (server/main.ts) が使う、決まりの部分。
// 打ち直しの頼みを確かめる所と、
// WebSocket (RFC 6455) でブラウザへ文字を押し出すのに要る所 (握手の返事と、文字のフレーム) だけを持つ。
// Node の標準のモジュールだけで動く。TypeScript のまま Node で実行する (型を消すだけなので、消せる書き方だけを使う)。
// test/ で試験する。
import crypto from "node:crypto";
import {
  MAX_THINK_SECONDS,
  STATE_FINISHED,
  STATE_PLAYING,
  STATE_WAITING,
  type Color,
  type Game,
  type GameSnapshot,
  type Progress,
  type Settings,
  type Think,
} from "../shared/progress.ts";

// 進み具合の行から局ごとの様子を作る所は、Pages の再生のページと共有する (shared/progressCore.ts)
export {
  applyEvent,
  duration,
  estimatedEnd,
  message,
  settingsOf,
  snapshot,
  splitLines,
  summarize,
  type ProgressEvent,
} from "../shared/progressCore.ts";
export { MAX_THINK_SECONDS, STATE_FINISHED, STATE_PLAYING, STATE_WAITING };
export type { Color, Game, GameSnapshot, Progress, Settings, Think };

/**
 * ページから届いた打ち直しの頼み ({"think": 60} か {"think": "ci"}) を確かめる。形が違えば null。
 * 信用しない入力なので、決まった形のほかは受け付けない。
 */
export function parseRestart(text: string): Think | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  const think = (data as Record<string, unknown>).think;
  if (think === "ci") return "ci";
  if (typeof think === "number" && Number.isInteger(think) && think >= 1 && think <= MAX_THINK_SECONDS) return think;
  return null;
}

// ---- WebSocket ----

// RFC 6455 §1.3 で決まっている値。握手の鍵にこれをつないで SHA-1 を取る
const HANDSHAKE_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const FIN_TEXT = 0x81;
const LENGTH_16_BITS = 126;
const LENGTH_64_BITS = 127;
const MAX_16_BITS = 0xffff;
const OPCODE_CLOSE = 0x8;

export function acceptKey(clientKey: string): string {
  return crypto.createHash("sha1").update(clientKey + HANDSHAKE_GUID).digest("base64");
}

/** サーバーから送る文字のフレーム。サーバーからのフレームはマスクしない (RFC 6455 §5.1)。 */
export function textFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  let head: Buffer;
  if (payload.length < LENGTH_16_BITS) {
    head = Buffer.from([FIN_TEXT, payload.length]);
  } else if (payload.length <= MAX_16_BITS) {
    head = Buffer.alloc(4);
    head[0] = FIN_TEXT;
    head[1] = LENGTH_16_BITS;
    head.writeUInt16BE(payload.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = FIN_TEXT;
    head[1] = LENGTH_64_BITS;
    head.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([head, payload]);
}

/** ブラウザから届いたフレームが、閉じる知らせか。 */
export function isCloseFrame(data: Buffer): boolean {
  return data.length > 0 && (data[0] & 0x0f) === OPCODE_CLOSE;
}
