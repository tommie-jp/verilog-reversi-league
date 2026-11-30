// 進み具合のページのサーバー (league/live_server.mts) が使う、決まりの部分。
// 進み具合のファイル (league.run --progress が書く JSON Lines) の行から局ごとの様子を作る所と、
// WebSocket (RFC 6455) でブラウザへ文字を押し出すのに要る所 (握手の返事と、文字のフレーム) だけを持つ。
// Node の標準のモジュールだけで動く。TypeScript のまま Node で実行する (型を消すだけなので、消せる書き方だけを使う)。
// tests/js/ で試験する。
import crypto from "node:crypto";

export const STATE_WAITING = "waiting";
export const STATE_PLAYING = "playing";
export const STATE_FINISHED = "finished";
const SQUARES = 64;

export type GameState = typeof STATE_WAITING | typeof STATE_PLAYING | typeof STATE_FINISHED;
type Color = "black" | "white";

/** 進み具合のファイルの 1 行。信用しない入力なので、項目は使う所で確かめる。 */
export type ProgressEvent = Record<string, unknown>;

export interface Game {
  readonly black: string;
  readonly white: string;
  readonly state: GameState;
  readonly number: number; // 打ち終わった手の数 (パスも数える)
  readonly moves: readonly string[];
  readonly blackDiscs: number;
  readonly whiteDiscs: number;
  readonly depths: Readonly<Record<Color, number | null>>;
  readonly winner: string;
  readonly reason: string;
  // 最初の手と直前の手を書いた時刻 (UNIX 時間の秒)
  readonly firstMoveAt: number | null;
  readonly lastMoveAt: number | null;
}

export interface GameSnapshot extends Game {
  readonly estimatedEnd: number | null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

// ---- 進み具合 ----

/** 書き終わった行 (改行まで) だけを取り出す。書きかけの最後の行は rest に残す。 */
export function splitLines(text: string): { events: ProgressEvent[]; rest: string } {
  const end = text.lastIndexOf("\n") + 1;
  const events: ProgressEvent[] = [];
  for (const line of text.slice(0, end).split("\n")) {
    if (line === "") continue;
    try {
      const event: unknown = JSON.parse(line);
      if (event !== null && typeof event === "object") events.push(event as ProgressEvent);
    } catch {
      // 壊れた行は飛ばす
    }
  }
  return { events, rest: text.slice(end) };
}

function newGame(black: unknown, white: unknown): Game {
  return {
    black: String(black),
    white: String(white),
    state: STATE_WAITING,
    number: 0,
    moves: [],
    blackDiscs: 2,
    whiteDiscs: 2,
    depths: { black: null, white: null },
    winner: "",
    reason: "",
    firstMoveAt: null,
    lastMoveAt: null,
  };
}

/** 1 行を当てはめた、新しい局の並びを返す。元の並びは変えない。 */
export function applyEvent(games: readonly Game[], event: ProgressEvent): readonly Game[] {
  if (event.event === "pairs" && Array.isArray(event.pairs)) {
    return event.pairs
      .filter((pair): pair is unknown[] => Array.isArray(pair) && pair.length === 2)
      .map(([black, white]) => newGame(black, white));
  }
  const index = event.game;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= games.length) return games;
  const game = games[index];
  let next = game;
  if (event.event === "move") {
    const at = typeof event.at === "number" ? event.at : null;
    const color: Color = event.color === "white" ? "white" : "black";
    next = {
      ...game,
      state: STATE_PLAYING,
      number: asNumber(event.number, game.number + 1),
      moves: [...game.moves, String(event.move)],
      blackDiscs: asNumber(event.black_discs, game.blackDiscs),
      whiteDiscs: asNumber(event.white_discs, game.whiteDiscs),
      depths: { ...game.depths, [color]: typeof event.depth === "number" ? event.depth : null },
      firstMoveAt: game.firstMoveAt ?? at,
      lastMoveAt: at,
    };
  } else if (event.event === "end") {
    next = {
      ...game,
      state: STATE_FINISHED,
      winner: String(event.winner),
      reason: String(event.reason),
      blackDiscs: asNumber(event.black_discs, game.blackDiscs),
      whiteDiscs: asNumber(event.white_discs, game.whiteDiscs),
    };
  }
  return games.map((item, i) => (i === index ? next : item));
}

export function summarize(events: readonly ProgressEvent[]): readonly Game[] {
  return events.reduce<readonly Game[]>(applyEvent, []);
}

/**
 * 終わる時刻の見込み (UNIX 時間の秒)。対局中で 2 手以上進んでいるときだけ出せる。それ以外は null。
 * ここまでの 1 手あたりの時間に、空いている升の数を掛ける (league/progress.py と同じ決め方)。
 */
export function estimatedEnd(game: Game): number | null {
  if (game.state !== STATE_PLAYING || game.number < 2) return null;
  if (game.firstMoveAt === null || game.lastMoveAt === null) return null;
  const secondsPerMove = (game.lastMoveAt - game.firstMoveAt) / (game.number - 1);
  return game.lastMoveAt + secondsPerMove * (SQUARES - game.blackDiscs - game.whiteDiscs);
}

/** ブラウザへ送る形。局ごとの様子に、終わる時刻の見込みを足す。 */
export function snapshot(games: readonly Game[]): GameSnapshot[] {
  return games.map((game) => ({ ...game, estimatedEnd: estimatedEnd(game) }));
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
