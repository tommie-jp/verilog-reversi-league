// 進み具合のページのサーバー (server/main.ts) が使う、決まりの部分。
// 進み具合のファイル (league.run --progress が書く JSON Lines) の行から局ごとの様子を作る所と、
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

export { MAX_THINK_SECONDS, STATE_FINISHED, STATE_PLAYING, STATE_WAITING };
export type { Color, Game, GameSnapshot, Progress, Settings, Think };

const SQUARES = 64;

/** 進み具合のファイルの 1 行。信用しない入力なので、項目は使う所で確かめる。 */
export type ProgressEvent = Record<string, unknown>;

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

// 実時間とシミュレーションの時間の比を出すのに要る、シミュレーションの時間の合計 (秒)。短いと比がぶれる
const MIN_SIM_SECONDS_FOR_RATIO = 0.5;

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
    startedAt: null,
    firstMoveAt: null,
    lastMoveAt: null,
    endedAt: null,
    toMove: null,
    turnStartedAt: null,
    realSeconds: 0,
    simSeconds: 0,
  };
}

function positiveSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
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
  const at = typeof event.at === "number" ? event.at : null;
  if (event.event === "start") {
    next = { ...game, state: STATE_PLAYING, startedAt: at, toMove: "black", turnStartedAt: at };
  } else if (event.event === "move") {
    const color: Color = event.color === "white" ? "white" : "black";
    const simSeconds = typeof event.time_us === "number" && event.time_us >= 0 ? event.time_us / 1_000_000 : null;
    const timed = simSeconds !== null && at !== null && game.turnStartedAt !== null;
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
      toMove: color === "black" ? "white" : "black",
      turnStartedAt: at,
      realSeconds: timed ? game.realSeconds + (at - (game.turnStartedAt as number)) : game.realSeconds,
      simSeconds: timed ? game.simSeconds + (simSeconds as number) : game.simSeconds,
    };
  } else if (event.event === "end") {
    next = {
      ...game,
      state: STATE_FINISHED,
      endedAt: at,
      winner: String(event.winner),
      reason: String(event.reason),
      blackDiscs: asNumber(event.black_discs, game.blackDiscs),
      whiteDiscs: asNumber(event.white_discs, game.whiteDiscs),
      toMove: null,
      turnStartedAt: null,
    };
  }
  return games.map((item, i) => (i === index ? next : item));
}

export function summarize(events: readonly ProgressEvent[]): readonly Game[] {
  return events.reduce<readonly Game[]>(applyEvent, []);
}

/**
 * 終わる時刻の見込み (UNIX 時間の秒)。出せなければ null。
 * ここまでの 1 手あたりの時間に、空いている升の数を掛ける (league/progress.py と同じ決め方)。
 * 局の始まりの時刻があれば 1 手目から、無ければ (古い行) 2 手目から出せる。
 */
export function estimatedEnd(game: Game): number | null {
  if (game.state !== STATE_PLAYING || game.lastMoveAt === null) return null;
  let secondsPerMove: number;
  if (game.startedAt !== null && game.number >= 1) {
    secondsPerMove = (game.lastMoveAt - game.startedAt) / game.number;
  } else if (game.firstMoveAt !== null && game.number >= 2) {
    secondsPerMove = (game.lastMoveAt - game.firstMoveAt) / (game.number - 1);
  } else {
    return null;
  }
  return game.lastMoveAt + secondsPerMove * (SQUARES - game.blackDiscs - game.whiteDiscs);
}

function ratio(real: number, sim: number): number | null {
  return sim >= MIN_SIM_SECONDS_FOR_RATIO ? real / sim : null;
}

/**
 * ブラウザへ送る形。局ごとの様子に、終わる時刻の見込みと、実時間とシミュレーションの時間の比を足す。
 * 比は、その局で数えた手から出す。まだ出せない局 (始まったばかり) は、全部の局を合わせた比を使う。
 */
export function snapshot(games: readonly Game[]): GameSnapshot[] {
  const overall = ratio(
    games.reduce((sum, game) => sum + game.realSeconds, 0),
    games.reduce((sum, game) => sum + game.simSeconds, 0),
  );
  return games.map((game) => ({
    ...game,
    estimatedEnd: estimatedEnd(game),
    duration: duration(game),
    realPerSim: ratio(game.realSeconds, game.simSeconds) ?? overall,
  }));
}

/**
 * 対戦時間 (秒)。局の始まりから終わりまで。終わっていなければ null。
 * 局の始まりの時刻が無い古い行では、最初の手の時刻から数える (1 手目の考えた時間は入らない)。
 */
export function duration(game: Game): number | null {
  const from = game.startedAt ?? game.firstMoveAt;
  if (game.state !== STATE_FINISHED || game.endedAt === null || from === null) return null;
  return Math.max(0, game.endedAt - from);
}

/** 最後の pairs の行から、1 手の持ち時間を取り出す。 */
export function settingsOf(events: readonly ProgressEvent[]): Settings {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.event === "pairs") {
      return { thinkSeconds: positiveSeconds(event.think_seconds), limitSeconds: positiveSeconds(event.limit_seconds) };
    }
  }
  return { thinkSeconds: null, limitSeconds: null };
}

/** 行の並びから、ブラウザへ送る中身を作る。 */
export function message(events: readonly ProgressEvent[]): Progress {
  return { games: snapshot(summarize(events)), settings: settingsOf(events) };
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
