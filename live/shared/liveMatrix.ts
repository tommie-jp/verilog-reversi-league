// ライブのページの対戦表。成績のページの対戦表 (league/site.py の matrix_section) と同じ並びで、
// 打ち終わった局は行の CPU から見た「勝-敗-分」、打っている最中の局は黒と白の石の数を出す。
// 画面に触らないので、Node の試験 (test/liveMatrix.test.ts) から呼べる。
import { STATE_FINISHED, STATE_PLAYING, type Game } from "./progress.ts";

// 参考の相手の名前の頭 (league/run.py と同じ)。成績のページと同じく、表の後ろに回す
const REFERENCE_PREFIX = "ref/";

/** 打っている最中の局の石の数。 */
export interface LiveDiscs {
  readonly black: number;
  readonly white: number;
  // 行の CPU が黒か
  readonly isRowBlack: boolean;
}

/** 対戦表の 1 つの升。 */
export interface MatrixCell {
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  // 打ち終わった局の数
  readonly finished: number;
  readonly live: readonly LiveDiscs[];
}

export interface Matrix {
  // 欄の CPU (番号は 1 から、この並びで振る)
  readonly players: readonly string[];
  // 行の CPU。成績のページと同じく、参考の相手は欄にだけ出す
  readonly rows: readonly string[];
  // cells[行][欄]。同じ CPU どうしや、組んでいない組は null
  readonly cells: readonly (readonly (MatrixCell | null)[])[];
}

function isReference(name: string): boolean {
  return name.startsWith(REFERENCE_PREFIX);
}

/** 局の並び (前回の順位の高い組から) で初めて出た順に並べ、参考の相手は後ろに回す。 */
export function matrixPlayers(games: readonly Game[]): string[] {
  const seen = [...new Set(games.flatMap((game) => [game.black, game.white]))];
  return [...seen.filter((name) => !isReference(name)), ...seen.filter(isReference).sort()];
}

function outcome(game: Game, me: string): "win" | "loss" | "draw" | null {
  if (game.state !== STATE_FINISHED) return null;
  if (game.winner === "draw") return "draw";
  if (game.winner !== "black" && game.winner !== "white") return null;
  return game[game.winner] === me ? "win" : "loss";
}

function cellFor(games: readonly Game[], me: string, them: string): MatrixCell | null {
  const mine = games.filter(
    (game) => (game.black === me && game.white === them) || (game.black === them && game.white === me),
  );
  if (mine.length === 0) return null;
  const results = mine.map((game) => outcome(game, me));
  return {
    wins: results.filter((r) => r === "win").length,
    losses: results.filter((r) => r === "loss").length,
    draws: results.filter((r) => r === "draw").length,
    finished: results.filter((r) => r !== null).length,
    live: mine
      .filter((game) => game.state === STATE_PLAYING)
      .map((game) => ({ black: game.blackDiscs, white: game.whiteDiscs, isRowBlack: game.black === me })),
  };
}

export function buildMatrix(games: readonly Game[]): Matrix {
  const players = matrixPlayers(games);
  // 参考の相手は後ろに並ぶので、行の i 番目と欄の i 番目は同じ CPU
  const rows = players.filter((name) => !isReference(name));
  return {
    players,
    rows,
    cells: rows.map((me) => players.map((them) => (me === them ? null : cellFor(games, me, them)))),
  };
}

/** 「勝-敗-分」の色の名前 (成績のページと同じ win・loss・even)。 */
export function mood(cell: MatrixCell): "win" | "loss" | "even" {
  if (cell.wins > cell.losses) return "win";
  if (cell.wins < cell.losses) return "loss";
  return "even";
}
