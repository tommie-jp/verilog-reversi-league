// Pages の再生のページ (src/replayMain.ts) が使う、決まりの部分。
//   - 順位表の履歴 (league.site が出す history.json) を確かめて、1 回分の局を取り出す
//   - 1 局の棋譜から、進み具合の行 (league.run --progress が書くのと同じ形) を作り直す
// 作った行を shared/progressCore.ts の message() に通せば、手元のライブのページと同じ表示になる。
// 画面にもブラウザの API にも触らないので、Node の試験 (test/replayEvents.test.ts) から呼べる。

// league/results.py の MAX_PLIES と、league/replay.js の MOVE_PATTERN・MAX_MOVES と同じ
const MAX_PLIES = 128;
const MOVE_PATTERN = /^(?:[a-h][1-8]|pass)$/;
// league/history.py の COMMIT_PATTERN と同じ
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const MAX_NAME_LENGTH = 100;
const MAX_REASON_LENGTH = 40;
const MAX_DEPTH = 64;
const MAX_TIME_US = 3_600_000_000;
const MAX_ROUNDS = 100;
// league/results.py の MAX_GAMES と同じ
const MAX_GAMES = 2000;
const SQUARES = 64;
const WINNERS: ReadonlySet<string> = new Set(["black", "white", "draw"]);

const US_PER_SECOND = 1_000_000;
// 考えた時間を数えない手 (参考の相手) を、再生で何秒にするか (等速のとき)
export const UNTIMED_MOVE_SECONDS = 0.7;
// 考えた時間が 0 に近い手 (パスなど) も、盤が動いたのが見えるように空ける時間 (等速のとき)
const MIN_MOVE_SECONDS = 0.05;
// 再生の速さとして受け付ける倍率
export const SPEEDS: readonly number[] = [1, 4, 16];

/** 履歴の 1 局 (league/results.py の games の 1 つ)。再生に使う項目だけ。 */
export interface ReplayGame {
  readonly black: string;
  readonly white: string;
  readonly winner: string;
  readonly reason: string;
  readonly blackDiscs: number;
  readonly whiteDiscs: number;
  readonly moves: readonly string[];
  // 手ごとの考えた時間 (マイクロ秒)。数えない手は null。この項目が無い古い回は null
  readonly timesUs: readonly (number | null)[] | null;
  readonly depths: readonly (number | null)[] | null;
}

/** 履歴の 1 回分 (1 回の総当たり)。 */
export interface ReplayRound {
  readonly commit: string;
  readonly date: string;
  readonly games: readonly ReplayGame[];
}

/** 手ごとの盤の石の数。league/replay.js の replay() と count() から作る (Node の試験と、ブラウザとで読み方が違うので渡す)。 */
export type DiscCounter = (moves: readonly string[]) => readonly { readonly black: number; readonly white: number }[];

export class ReplayError extends Error {}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new ReplayError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isInt(value: unknown, low: number, high: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
}

function isName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_LENGTH;
}

function optionalList(game: Record<string, unknown>, key: string, high: number, length: number): (number | null)[] | null {
  if (!(key in game)) return null;
  const list = game[key];
  check(Array.isArray(list) && list.length === length, `${key} が手数と合わない`);
  check(
    list.every((item) => item === null || isInt(item, 0, high)),
    `${key} に数でないものがある`,
  );
  return list as (number | null)[];
}

function parseGame(data: unknown): ReplayGame {
  check(isRecord(data), "局が object でない");
  check(isName(data.black) && isName(data.white), "名前の形が違う");
  check(typeof data.winner === "string" && WINNERS.has(data.winner), "winner が違う");
  check(typeof data.reason === "string" && data.reason.length <= MAX_REASON_LENGTH, "reason が違う");
  check(isInt(data.black_discs, 0, SQUARES) && isInt(data.white_discs, 0, SQUARES), "石の数が違う");
  const moves = data.moves;
  check(Array.isArray(moves) && moves.length <= MAX_PLIES, "棋譜 (moves) が無いか、長すぎる");
  check(
    moves.every((move) => typeof move === "string" && MOVE_PATTERN.test(move)),
    "棋譜に手の形でないものがある",
  );
  return {
    black: data.black,
    white: data.white,
    winner: data.winner,
    reason: data.reason,
    blackDiscs: data.black_discs,
    whiteDiscs: data.white_discs,
    moves: moves as string[],
    timesUs: optionalList(data, "times_us", MAX_TIME_US, moves.length),
    depths: optionalList(data, "depths", MAX_DEPTH, moves.length),
  };
}

function parseRound(data: unknown): ReplayRound {
  check(isRecord(data), "回が object でない");
  check(typeof data.commit === "string" && COMMIT_PATTERN.test(data.commit), "commit の形が違う");
  check(typeof data.date === "string", "date が無い");
  const results = data.results;
  check(isRecord(results) && Array.isArray(results.games), "results.games が無い");
  check(results.games.length <= MAX_GAMES, "局が多すぎる");
  return { commit: data.commit, date: data.date, games: results.games.map(parseGame) };
}

/**
 * history.json の中身を確かめて、再生できる回の並び (新しい順) にする。履歴そのものの形が違えば ReplayError。
 * 名前や手は参加者が付けたものなので、決まった形のほかは受け付けない。
 * 形の違う回 (棋譜を記録していない古い回も) は、再生できないので飛ばす。
 */
export function parseHistory(data: unknown): ReplayRound[] {
  check(isRecord(data) && Array.isArray(data.rounds), "履歴の形が違う");
  check(data.rounds.length <= MAX_ROUNDS, "回が多すぎる");
  return data.rounds.flatMap((round) => {
    try {
      return [parseRound(round)];
    } catch (error) {
      if (error instanceof ReplayError) return [];
      throw error;
    }
  });
}

/**
 * commit の頭 (7 文字以上) が合う回。commit を省けば一番新しい回。
 * 指定した回が無い (棋譜の無い古い回か、履歴から落ちた回) ときや、回が 1 つも無いときは null。
 * 別の回に黙って戻すと、表示の commit と違う局を見せてしまうので戻さない。
 */
export function pickRound(rounds: readonly ReplayRound[], commit: string | null): ReplayRound | null {
  if (commit === null) return rounds[0] ?? null;
  if (!/^[0-9a-f]{7,40}$/.test(commit)) return null;
  return rounds.find((round) => round.commit.startsWith(commit)) ?? null;
}

/** 再生の仕方。base は再生の 0 秒目にあたる時刻 (UNIX 時間の秒)、speed は倍率。 */
export interface ReplayTiming {
  readonly base: number;
  readonly speed: number;
  // 1 手の持ち時間の表示 (分からなければ null)
  readonly thinkSeconds: number | null;
  readonly limitSeconds: number | null;
}

/** 1 手に再生でかける時間 (等速のときの秒)。 */
export function moveSeconds(timeUs: number | null): number {
  if (timeUs === null) return UNTIMED_MOVE_SECONDS;
  return Math.max(MIN_MOVE_SECONDS, timeUs / US_PER_SECOND);
}

type Event = Record<string, unknown> & { readonly at: number };

function gameEvents(game: ReplayGame, index: number, timing: ReplayTiming, counter: DiscCounter): Event[] {
  const counts = counter(game.moves);
  const events: Event[] = [{ event: "start", game: index, at: timing.base }];
  let elapsed = 0;
  game.moves.forEach((move, ply) => {
    const timeUs = game.timesUs?.[ply] ?? null;
    elapsed += moveSeconds(timeUs);
    events.push({
      event: "move",
      game: index,
      number: ply + 1,
      color: ply % 2 === 0 ? "black" : "white",
      move,
      black_discs: counts[ply]?.black ?? game.blackDiscs,
      white_discs: counts[ply]?.white ?? game.whiteDiscs,
      depth: game.depths?.[ply] ?? null,
      time_us: timeUs,
      at: timing.base + elapsed / timing.speed,
    });
  });
  events.push({
    event: "end",
    game: index,
    winner: game.winner,
    reason: game.reason,
    black_discs: game.blackDiscs,
    white_discs: game.whiteDiscs,
    at: timing.base + elapsed / timing.speed,
  });
  return events;
}

/**
 * 局の並びから、進み具合の行を作る。どの局も再生の 0 秒目に始め、手ごとの考えた時間だけ進める。
 * 倍率 speed で縮めても、行の time_us は元のまま (持ち時間の棒は、実時間との比で速く減る)。
 * 行は時刻の順。同じ時刻なら、局の番号の順。
 */
export function replayEvents(games: readonly ReplayGame[], timing: ReplayTiming, counter: DiscCounter): Event[] {
  const pairs: Event = {
    event: "pairs",
    pairs: games.map((game) => [game.black, game.white]),
    think_seconds: timing.thinkSeconds,
    limit_seconds: timing.limitSeconds,
    at: timing.base,
  };
  const all = games.flatMap((game, index) => gameEvents(game, index, timing, counter));
  // sort は安定なので、同じ時刻の行は局の番号の順・1 局の中の順のまま
  return [pairs, ...all.sort((a, b) => a.at - b.at)];
}

/**
 * 1 手の持ち時間の目安 (秒)。履歴には持ち時間が残らないので、一番長く考えた手の秒数を、整数の秒に丸めて出す
 * (CPU は上限を少し過ぎてから手を返すので、切り上げると 1 秒の上限が 2 秒に見える)。1 秒より短ければ 1 秒。
 * 考えた時間を数えた手が 1 つも無ければ null。
 */
export function guessThinkSeconds(games: readonly ReplayGame[]): number | null {
  const longest = Math.max(0, ...games.flatMap((game) => (game.timesUs ?? []).filter((t): t is number => t !== null)));
  return longest > 0 ? Math.max(1, Math.round(longest / US_PER_SECOND)) : null;
}

/**
 * 終わった局の対戦時間と終わりの時刻を、速さ speed で縮める前の長さに戻す (表示は CI で打ったときの長さにする)。
 * 推定終了時刻と持ち時間の棒は、再生の時間のままでよいので変えない。
 */
export function atOriginalPace<T extends { readonly startedAt: number | null; readonly endedAt: number | null; readonly duration: number | null }>(
  games: readonly T[],
  speed: number,
): T[] {
  return games.map((game) =>
    game.duration === null || game.startedAt === null || game.endedAt === null
      ? game
      : { ...game, endedAt: game.startedAt + (game.endedAt - game.startedAt) * speed, duration: game.duration * speed },
  );
}
