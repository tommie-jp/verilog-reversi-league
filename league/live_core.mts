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
  // 局の始まり・最初の手・直前の手を書いた時刻 (UNIX 時間の秒)
  readonly startedAt: number | null;
  readonly firstMoveAt: number | null;
  readonly lastMoveAt: number | null;
  // 手番の側と、その側が考え始めた時刻 (局の始まりか、直前の手の時刻)。終わった局は null
  readonly toMove: Color | null;
  readonly turnStartedAt: number | null;
  // 考えた時間を数えた手の、実時間の合計とシミュレーションの時間の合計 (秒)。持ち時間の減り方を合わせるのに使う
  readonly realSeconds: number;
  readonly simSeconds: number;
}

export interface GameSnapshot extends Game {
  readonly estimatedEnd: number | null;
  // 実時間の 1 秒が、シミュレーションの何秒にあたるかの逆数 (実時間 / シミュレーションの時間)。分からなければ null
  readonly realPerSim: number | null;
}

// ページから打ち直しを頼むときの、1 手の持ち時間の上限 (秒)。CPU のパラメータ THINK_CLOCKS は 32 ビットの
// 符号付き整数なので、27 MHz で 79 秒 (21.33 億クロック) まで。80 秒だと 21.6 億で溢れる
export const MAX_THINK_SECONDS = 79;

/** 打ち直すときの 1 手の持ち時間。"ci" は CPU の設定のまま (CI と同じ)。 */
export type Think = "ci" | number;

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

/** 1 手の持ち時間。thinkSeconds が null なら CPU の設定のまま。古い行からは、どちらも null。 */
export interface Settings {
  readonly thinkSeconds: number | null;
  readonly limitSeconds: number | null;
}

/** ブラウザへ送る中身。 */
export interface Message {
  readonly games: GameSnapshot[];
  readonly settings: Settings;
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
    realPerSim: ratio(game.realSeconds, game.simSeconds) ?? overall,
  }));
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
export function message(events: readonly ProgressEvent[]): Message {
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
