// Pages のライブのページ (src/actionMain.ts) が使う、決まりの部分。
//   - いま CI で打っている順位表の、ライブのサーバーの場所 (league.site が出す live/current.json) を確かめる
//   - そのサーバーから WebSocket で届いた中身を確かめる
// サーバーは、参加者のコードを動かすジョブの中で、トンネルごしに出している。参加者のコードが偽の中身を
// 流せるので、決まった形のほかは受け付けない (描く側は文字としてだけ出す)。
// 画面にもブラウザの API にも触らないので、Node の試験 (test/liveAction.test.ts) から呼べる。
import {
  STATE_FINISHED,
  STATE_PLAYING,
  STATE_WAITING,
  type Color,
  type GameSnapshot,
  type HostInfo,
  type Settings,
} from "./progress.ts";

// league/site.py の LIVE_URL_PATTERN と同じ。cloudflared のクイックトンネルの URL だけを受け付ける
const TUNNEL_PATTERN = /^https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com$/;
const MAX_RUN_ID = Number.MAX_SAFE_INTEGER;
// league/results.py の MAX_GAMES・MAX_PLIES と同じ
const MAX_GAMES = 2000;
const MAX_PLIES = 128;
const MAX_NAME_LENGTH = 100;
const MAX_TEXT_LENGTH = 200;
const MAX_DEPTH = 64;
const SQUARES = 64;
const MOVE_PATTERN = /^(?:[a-h][1-8]|pass)$/;
const STATES: ReadonlySet<string> = new Set([STATE_WAITING, STATE_PLAYING, STATE_FINISHED]);
const WINNERS: ReadonlySet<string> = new Set(["", "black", "white", "draw"]);

/** いま打っている順位表のライブのサーバー。打っていなければ null。 */
export interface LiveTarget {
  // WebSocket の URL (wss://<トンネル>/ws)
  readonly socketUrl: string;
  // Actions の実行の番号
  readonly run: number;
}

/** live/current.json の中身を確かめる。打っていないか、形が違えば null。 */
export function parseCurrent(data: unknown): LiveTarget | null {
  if (!isRecord(data)) return null;
  const { url, run } = data;
  if (typeof url !== "string" || !TUNNEL_PATTERN.test(url)) return null;
  if (!isInt(run, 1, MAX_RUN_ID)) return null;
  return { socketUrl: `wss://${url.slice("https://".length)}/ws`, run };
}

/** ライブのサーバーから届いた中身のうち、描くのに使う分。 */
export interface LiveMessage {
  readonly games: GameSnapshot[];
  readonly settings: Settings;
  readonly host: HostInfo | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isInt(value: unknown, low: number, high: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isAmountOrNull(value: unknown): value is number | null {
  return value === null || isAmount(value);
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function isDepth(value: unknown): value is number | null {
  return value === null || isInt(value, 0, MAX_DEPTH);
}

function parseGame(data: unknown): GameSnapshot | null {
  if (!isRecord(data)) return null;
  const moves = data.moves;
  const depths = data.depths;
  const ok =
    isText(data.black, MAX_NAME_LENGTH) &&
    isText(data.white, MAX_NAME_LENGTH) &&
    typeof data.state === "string" &&
    STATES.has(data.state) &&
    isInt(data.number, 0, MAX_PLIES) &&
    Array.isArray(moves) &&
    moves.length <= MAX_PLIES &&
    moves.every((move) => typeof move === "string" && MOVE_PATTERN.test(move)) &&
    isInt(data.blackDiscs, 0, SQUARES) &&
    isInt(data.whiteDiscs, 0, SQUARES) &&
    isRecord(depths) &&
    isDepth(depths.black) &&
    isDepth(depths.white) &&
    typeof data.winner === "string" &&
    WINNERS.has(data.winner) &&
    isText(data.reason, MAX_TEXT_LENGTH) &&
    isAmountOrNull(data.startedAt) &&
    isAmountOrNull(data.firstMoveAt) &&
    isAmountOrNull(data.lastMoveAt) &&
    isAmountOrNull(data.endedAt) &&
    (data.toMove === null || data.toMove === "black" || data.toMove === "white") &&
    isAmountOrNull(data.turnStartedAt) &&
    isAmount(data.realSeconds) &&
    isAmount(data.simSeconds) &&
    isAmountOrNull(data.estimatedEnd) &&
    isAmountOrNull(data.duration) &&
    isAmountOrNull(data.realPerSim);
  if (!ok) return null;
  // 確かめた項目だけを写す (知らない項目は捨てる)
  return {
    black: data.black as string,
    white: data.white as string,
    state: data.state as GameSnapshot["state"],
    number: data.number as number,
    moves: moves as string[],
    blackDiscs: data.blackDiscs as number,
    whiteDiscs: data.whiteDiscs as number,
    depths: { black: depths.black as number | null, white: depths.white as number | null },
    winner: data.winner as string,
    reason: data.reason as string,
    startedAt: data.startedAt as number | null,
    firstMoveAt: data.firstMoveAt as number | null,
    lastMoveAt: data.lastMoveAt as number | null,
    endedAt: data.endedAt as number | null,
    toMove: data.toMove as Color | null,
    turnStartedAt: data.turnStartedAt as number | null,
    realSeconds: data.realSeconds as number,
    simSeconds: data.simSeconds as number,
    estimatedEnd: data.estimatedEnd as number | null,
    duration: data.duration as number | null,
    realPerSim: data.realPerSim as number | null,
  };
}

function parseSettings(data: unknown): Settings {
  const seconds = (value: unknown): number | null => (isAmount(value) && value > 0 ? value : null);
  if (!isRecord(data)) return { thinkSeconds: null, limitSeconds: null };
  return { thinkSeconds: seconds(data.thinkSeconds), limitSeconds: seconds(data.limitSeconds) };
}

/** PC の情報は飾りなので、形が違えば出さない (null)。 */
function parseHost(data: unknown): HostInfo | null {
  if (!isRecord(data)) return null;
  const ok =
    isText(data.name, MAX_TEXT_LENGTH) &&
    isText(data.cpu, MAX_TEXT_LENGTH) &&
    isInt(data.cores, 1, 4096) &&
    (data.bogomips === null || isAmount(data.bogomips)) &&
    isAmount(data.memoryBytes) &&
    isText(data.os, MAX_TEXT_LENGTH);
  if (!ok) return null;
  return {
    name: data.name as string,
    cpu: data.cpu as string,
    cores: data.cores as number,
    bogomips: data.bogomips as number | null,
    memoryBytes: data.memoryBytes as number,
    os: data.os as string,
  };
}

/** WebSocket で届いた文字を確かめる。JSON でないか、形の違う局が 1 つでもあれば null (その知らせは捨てる)。 */
export function parseLiveMessage(text: string): LiveMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data) || !Array.isArray(data.games) || data.games.length > MAX_GAMES) return null;
  const games: GameSnapshot[] = [];
  for (const item of data.games) {
    const game = parseGame(item);
    if (game === null) return null;
    games.push(game);
  }
  return { games, settings: parseSettings(data.settings), host: parseHost(data.host) };
}
