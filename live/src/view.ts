// 局ごとのカード (名前・優勢ゲージ・盤・持ち時間の棒・数) と、上の 1 行の様子を描く。
//
// 持ち時間の棒は、手番の側が考え始めてからの時間で、刻々と減らす (requestAnimationFrame)。
// 考える時間はシミュレーションのクロックで数えるので、実時間とは進み方が違う (シミュレーションの 1 秒が、実時間で
// 1.5 秒ほど)。サーバーが手ごとに測った比 (realPerSim) で実時間をシミュレーションの時間に直して減らす。目安の表示。
//
// 優勢ゲージは、格闘ゲームの体力ゲージのように、左から黒・右から白が伸びて真ん中でぶつかる。
// 長さは、いまの石の数の比。CPU は評価値を知らせないので、審判が確かに分かる石の数を使う
// (途中の石の数が多いほど有利とは限らない)。手が進むと、前の長さから新しい長さへ動く (CSS の transition)。
import type { Color, GameSnapshot, Settings } from "../shared/progress.ts";
import { element } from "./dom.ts";
import { playerParts } from "./links.ts";
import { rules } from "./replay.ts";

const SIZE = 8;
const COLUMNS = "abcdefgh";
const NO_VALUE = "-";
const MOVE_PATTERN = /^(?:[a-h][1-8]|pass)$/;
const WINNERS: Readonly<Record<string, string>> = { black: "黒の勝ち", white: "白の勝ち", draw: "引き分け" };
const COLOR_LABELS: Readonly<Record<Color, string>> = { black: "● 黒", white: "○ 白" };
const CROWN = "👑";
// 持ち時間の棒の色を変える、残りの割合
const LOW_RATIO = 0.3;
const CRITICAL_RATIO = 0.1;

interface Clock {
  readonly fill: HTMLElement;
  readonly text: HTMLElement;
  readonly bar: HTMLElement;
  readonly game: GameSnapshot;
  readonly total: number;
}

// 刻々と書き直す持ち時間の棒
let clocks: Clock[] = [];
// いまの時刻 (ミリ秒)。再生のページは、一時停止の間は止めた時刻を返すものに差し替える
let nowMs: () => number = () => Date.now();

/** 表示に使う時刻を差し替える (再生のページの一時停止用)。 */
export function setNow(source: () => number): void {
  nowMs = source;
}
// 局ごとの、前に描いた優勢ゲージの黒の割合 (0〜1)。新しい割合へ動かすのに使う
const previousShares = new Map<string, number>();
// 局ごとの、前に描いた手数。手が進んだときだけ、裏返すアニメを動かす (1 秒・30 秒ごとの書き直しでは動かさない)
const previousNumbers = new Map<string, number>();

function stateLabel(game: GameSnapshot): string {
  if (game.state === "waiting") return "待ち";
  if (game.state === "playing") return "対局中";
  const winner = WINNERS[game.winner] ?? String(game.winner);
  return game.reason === "normal" ? `終わり (${winner})` : `終わり (${winner}・${game.reason})`;
}

// 残りがこれより短くなったら、「あと N 秒」と秒で出す
export const SECONDS_DISPLAY_LIMIT = 60;

/** 推定終了時刻を「20:29 (あと 3 分)」の形にする。残りが 1 分を切ったら「あと 42 秒」と秒で出す。 */
function endLabel(end: number | null): string {
  if (end === null) return NO_VALUE;
  const left = Math.max(0, end - nowMs() / 1000);
  const time = new Date(end * 1000).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  if (left < SECONDS_DISPLAY_LIMIT) return `${time} (あと ${Math.floor(left)} 秒)`;
  return `${time} (あと ${Math.round(left / 60)} 分)`;
}

/** 残りが 1 分を切った推定終了時刻があるか (あれば、1 秒ごとに書き直す)。 */
export function hasSecondsCountdown(games: readonly GameSnapshot[]): boolean {
  const now = nowMs() / 1000;
  return games.some((game) => game.state === "playing" && game.estimatedEnd !== null && game.estimatedEnd - now < SECONDS_DISPLAY_LIMIT);
}

/** 対戦時間を「2 分 13 秒」の形にする。 */
export function durationLabel(seconds: number | null): string {
  if (seconds === null) return NO_VALUE;
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours} 時間 ${minutes} 分 ${rest} 秒`;
  return minutes > 0 ? `${minutes} 分 ${rest} 秒` : `${rest} 秒`;
}

export function secondsLabel(seconds: number): string {
  return `${Number(seconds.toFixed(1))} 秒`;
}

function thinkTimeLabel(settings: Settings): string | null {
  const { thinkSeconds, limitSeconds } = settings;
  if (thinkSeconds === null && limitSeconds === null) return null;
  const think = thinkSeconds === null ? "CPU の設定のまま" : secondsLabel(thinkSeconds);
  return limitSeconds === null ? think : `${think} (${secondsLabel(limitSeconds)}を超えると時間切れ)`;
}

/** 手番の側が考え始めてから使ったシミュレーションの時間 (秒) の目安。 */
function usedSeconds(game: GameSnapshot, nowMs: number): number {
  const real = Math.max(0, nowMs / 1000 - (game.turnStartedAt ?? nowMs / 1000));
  return game.realPerSim ? real / game.realPerSim : real;
}

function clockNode(game: GameSnapshot, settings: Settings): HTMLElement | null {
  // 棒の長さの基準は、CPU の持ち時間が分かればそれ、分からなければ時間切れまでの秒数
  const total = settings.thinkSeconds ?? settings.limitSeconds;
  if (game.state !== "playing" || game.toMove === null || game.turnStartedAt === null || total === null) return null;
  const box = element("div", "live-clock");
  const head = element("p", "live-clock-head");
  head.append(element("span", "", `持ち時間 ${COLOR_LABELS[game.toMove]}の番`));
  const text = element("span", "live-clock-text");
  head.append(text);
  const bar = element("div", "live-clock-bar");
  bar.setAttribute("role", "meter");
  bar.setAttribute("aria-label", "手番の側の持ち時間の残り");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", String(total));
  const fill = element("div", "live-clock-fill");
  bar.append(fill);
  box.append(head, bar);
  clocks.push({ fill, text, bar, game, total });
  return box;
}

/** 持ち時間の棒を、いまの時刻で書き直す。requestAnimationFrame で毎フレーム呼ぶ。 */
export function tickClocks(): void {
  const now = nowMs();
  for (const clock of clocks) {
    const left = Math.max(0, clock.total - usedSeconds(clock.game, now));
    const ratio = left / clock.total;
    clock.fill.style.width = `${(ratio * 100).toFixed(2)}%`;
    clock.fill.classList.toggle("is-low", ratio <= LOW_RATIO && ratio > CRITICAL_RATIO);
    clock.fill.classList.toggle("is-critical", ratio <= CRITICAL_RATIO);
    clock.text.textContent = `残り ${left.toFixed(1)} 秒 / ${secondsLabel(clock.total)}`;
    clock.bar.setAttribute("aria-valuenow", left.toFixed(0));
  }
  requestAnimationFrame(tickClocks);
}

function gaugeNode(game: GameSnapshot, key: string): HTMLElement {
  const total = game.blackDiscs + game.whiteDiscs;
  const share = total > 0 ? game.blackDiscs / total : 0.5;
  const gauge = element("div", "live-gauge");
  gauge.setAttribute("role", "img");
  gauge.setAttribute("aria-label", `優勢ゲージ (いまの石の数): 黒 ${game.blackDiscs}、白 ${game.whiteDiscs}`);
  const head = element("div", "live-gauge-head");
  head.append(
    element("span", "live-gauge-count is-black", `● ${game.blackDiscs}`),
    element("span", "live-gauge-vs", "VS"),
    element("span", "live-gauge-count is-white", `${game.whiteDiscs} ○`),
  );
  const bar = element("div", "live-gauge-bar");
  const black = element("div", "live-gauge-black");
  const white = element("div", "live-gauge-white");
  bar.append(black, white, element("div", "live-gauge-center"));
  gauge.append(head, bar);
  if (share > 0.5) gauge.classList.add("is-black-ahead");
  if (share < 0.5) gauge.classList.add("is-white-ahead");
  // 前の割合で描いてから、次のフレームで新しい割合にすると、CSS の transition で動く
  const place = (value: number): void => {
    black.style.width = `${(value * 100).toFixed(2)}%`;
    white.style.width = `${((1 - value) * 100).toFixed(2)}%`;
  };
  place(previousShares.get(key) ?? 0.5);
  requestAnimationFrame(() => requestAnimationFrame(() => place(share)));
  previousShares.set(key, share);
  return gauge;
}

function depthLabel(depth: number | null): string {
  return depth === null ? NO_VALUE : `${depth} 手`;
}

/**
 * 盤を描く。直前の手で裏返ったコマには、薄い黄色の光の輪を付ける (次の手まで残す)。
 * animate なら (手が進んだばかり)、裏返ったコマをくるっと回して色を変え、小さな ✦ を浮かべ、打ったコマを弾ませる。
 */
function boardNode(game: GameSnapshot, animate: boolean): HTMLElement {
  const states = rules.replay(game.moves.filter((move) => MOVE_PATTERN.test(move)));
  const state = states[states.length - 1];
  let last = -1;
  for (const item of states) if (item.last >= 0) last = item.last;
  const flipped = new Set(state.flipped);
  const board = element("div", "rv-board");
  board.setAttribute("role", "img");
  board.setAttribute("aria-label", `黒 ${game.blackDiscs}、白 ${game.whiteDiscs}`);
  board.append(element("span", "rv-label"));
  for (const letter of COLUMNS) board.append(element("span", "rv-label", letter));
  for (let row = 0; row < SIZE; row++) {
    board.append(element("span", "rv-label", String(row + 1)));
    for (let column = 0; column < SIZE; column++) {
      const index = row * SIZE + column;
      const classes = ["rv-cell"];
      if (state.board[index] === rules.BLACK) classes.push("is-black");
      else if (state.board[index] === rules.WHITE) classes.push("is-white");
      if (index === last) classes.push("is-last");
      if (flipped.has(index)) classes.push("is-flipped");
      if (animate && flipped.has(index)) classes.push("is-flipping");
      if (animate && index === state.last) classes.push("is-placed");
      const cell = element("span", classes.join(" "));
      cell.append(element("span", "rv-disc"));
      board.append(cell);
    }
  }
  return board;
}

/** CPU の名前を、GitHub のページへのリンクにする (新しいタブで開く)。リンクにしない部分は文字のまま。 */
function playerNode(name: string): HTMLElement {
  const node = element("span", "live-player");
  for (const part of playerParts(name)) {
    if (part.href === null) {
      node.append(part.text);
      continue;
    }
    const link = element("a", "", part.text);
    link.href = part.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    node.append(link);
  }
  return node;
}

function cardNode(game: GameSnapshot, number: number, settings: Settings): HTMLElement {
  const card = element("section", `live-card is-${game.state}`);
  card.append(element("h3", "", `${number} 局目`));
  const players = element("p", "live-players");
  // 終わった局では、勝った側の名前に冠を付ける (引き分けには付けない)
  const crown = (color: Color): string => (game.state === "finished" && game.winner === color ? `${CROWN} ` : "");
  players.append(`● ${crown("black")}`, playerNode(game.black), element("br"), `○ ${crown("white")}`, playerNode(game.white));
  const key = `${number}:${game.black}:${game.white}`;
  const before = previousNumbers.get(key);
  previousNumbers.set(key, game.number);
  card.append(players, gaugeNode(game, key), boardNode(game, before !== undefined && game.number > before));
  const clock = clockNode(game, settings);
  if (clock) card.append(clock);
  const facts = element("dl");
  const rows: [string, string][] = [
    ["状態", stateLabel(game)],
    ["手数", String(game.number)],
    ["石 (黒-白)", `${game.blackDiscs}-${game.whiteDiscs}`],
    ["直前の手", game.moves.length > 0 ? game.moves[game.moves.length - 1] : NO_VALUE],
    ["読み (黒・白)", `${depthLabel(game.depths.black)}・${depthLabel(game.depths.white)}`],
    // 終わった局は、推定終了時刻の代わりに、かかった時間を出す
    game.state === "finished" ? ["対戦時間", durationLabel(game.duration)] : ["推定終了時刻", endLabel(game.estimatedEnd)],
  ];
  for (const [name, value] of rows) facts.append(element("dt", "", name), element("dd", "", value));
  card.append(facts);
  return card;
}

export function summaryText(games: readonly GameSnapshot[], settings: Settings): string {
  if (games.length === 0) return "対局はまだ始まっていない";
  const count = (state: string): number => games.filter((game) => game.state === state).length;
  let text = `${games.length} 局のうち、終わり ${count("finished")}・対局中 ${count("playing")}・待ち ${count("waiting")}`;
  const think = thinkTimeLabel(settings);
  if (think !== null) text += `。1 手の持ち時間: ${think}`;
  // 全局が終わったら、最初の局の始まりから最後の局の終わりまでを、全体の対戦時間として出す
  if (count("finished") === games.length) {
    const starts = games.map((game) => game.startedAt ?? game.firstMoveAt);
    const ends = games.map((game) => game.endedAt);
    if (starts.every((value) => value !== null) && ends.every((value) => value !== null)) {
      const whole = Math.max(...(ends as number[])) - Math.min(...(starts as number[]));
      text += `。全局の対戦時間: ${durationLabel(whole)}`;
    }
    return text;
  }
  const ends = games.filter((game) => game.state === "playing").map((game) => game.estimatedEnd);
  if (ends.length > 0 && count("waiting") === 0 && ends.every((end) => end !== null)) {
    text += `。全局の推定終了時刻: ${endLabel(Math.max(...(ends as number[])))}`;
  }
  return text;
}

/** 全部の局を描き直す。 */
export function render(grid: HTMLElement, summary: HTMLElement, games: readonly GameSnapshot[], settings: Settings): void {
  clocks = [];
  summary.textContent = summaryText(games, settings);
  grid.replaceChildren(...games.map((game, index) => cardNode(game, index + 1, settings)));
}
