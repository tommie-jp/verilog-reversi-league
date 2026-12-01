// 盤のページ (replay.html) の再生。順位表の履歴 (../history.json) の 1 回分を、
// 手元のライブのページ (main.ts) と同じ盤・優勢ゲージ・持ち時間の棒・音で、打ったときの間合いのまま再生する。
//
// 棋譜から進み具合の行を作り直し (shared/replayEvents.ts)、時刻が来た行までを、サーバーと同じ組み立て
// (shared/progressCore.ts の message) に通して描く。行の時刻は「再生の起点 + 考えた時間 ÷ 速さ」なので、
// 持ち時間の棒や推定終了時刻は、ライブのページと同じ式のまま正しく動く。
//
// URL の引数: ?round=<commit の頭 7 文字以上> で回を選ぶ (省けば一番新しい回)。?game=<番号> でその局だけを再生する。
// 回は、ページの中の選び (#replay-round-select) でも選べる。どちらで動くかは boardMain.ts が決める。
import type { GameSnapshot, Settings } from "../shared/progress.ts";
import { message, type ProgressEvent } from "../shared/progressCore.ts";
import {
  atOriginalPace,
  guessThinkSeconds,
  parseHistory,
  pickRound,
  replayEvents,
  SPEEDS,
  type ReplayGame,
  type ReplayRound,
} from "../shared/replayEvents.ts";
import { byId } from "./dom.ts";
import { renderMatrix } from "./liveMatrix.ts";
import { discCounts } from "./replay.ts";
import { cutoff, paused, resumed, started, withSpeed, type ReplayClock } from "./replayClock.ts";
import { soundChanges } from "./sound.ts";
import { render, setNow, tickClocks } from "./view.ts";

const HISTORY_URL = "../history.json";
const REPO_URL = "https://github.com/tommie-jp/verilog-reversi-league";
// league/run.py の MOVE_TIME_LIMIT_S と同じ (CI の時間切れの線)
const LIMIT_SECONDS = 60;
const TICK_MS = 200;
// 手が進まなくても、持ち時間の数字や推定終了時刻を書き直す間隔
const REDRAW_MS = 1000;
const DEFAULT_SPEED = 1;
const PLAY_LABEL = "▶ 再生";
const PAUSE_LABEL = "❚❚ 一時停止";
const AGAIN_LABEL = "▶ もう一度";

const grid = byId<HTMLElement>("live-grid-root");
const summary = byId<HTMLElement>("live-summary");
const matrixRoot = byId<HTMLElement>("live-matrix");
const roundLine = byId<HTMLElement>("replay-round");
const playButton = byId<HTMLButtonElement>("replay-play");
const speedSelect = byId<HTMLSelectElement>("replay-speed");
const restartButton = byId<HTMLButtonElement>("replay-restart");
const allLink = byId<HTMLAnchorElement>("replay-all");
const roundSelect = byId<HTMLSelectElement>("replay-round-select");

interface Replay {
  readonly round: ReplayRound;
  readonly games: readonly ReplayGame[];
  readonly settings: Settings;
}

let replay: Replay | null = null;
let clock: ReplayClock = started(Date.now() / 1000, DEFAULT_SPEED);
let events: ProgressEvent[] = [];
let shown = -1;
let games: GameSnapshot[] = [];
let lastDraw = 0;

function now(): number {
  return Date.now() / 1000;
}

/** 表示に使う時刻 (ミリ秒)。止めている間は、止めた所の時刻にする (持ち時間の棒や推定終了時刻を進めない)。 */
function shownNowMs(): number {
  return clock.pausedAt === null ? Date.now() : cutoff(clock, now()) * 1000;
}

function rebuild(): void {
  if (replay === null) return;
  events = replayEvents(
    replay.games,
    { base: clock.base, speed: clock.speed, thinkSeconds: replay.settings.thinkSeconds, limitSeconds: LIMIT_SECONDS },
    discCounts,
  );
  shown = -1;
}

/** 時刻が来た行の数。行は時刻の順に並んでいる。 */
function visibleCount(until: number): number {
  let count = 0;
  while (count < events.length && (events[count].at as number) <= until) count++;
  return count;
}

function isFinished(): boolean {
  return events.length > 0 && shown === events.length;
}

function showButton(): void {
  if (isFinished()) playButton.textContent = AGAIN_LABEL;
  else playButton.textContent = clock.pausedAt === null ? PAUSE_LABEL : PLAY_LABEL;
}

function tick(): void {
  if (replay === null) return;
  const count = visibleCount(cutoff(clock, now()));
  const nowMs = Date.now();
  if (count === shown && nowMs - lastDraw < REDRAW_MS) return;
  if (count !== shown) {
    games = atOriginalPace(message(events.slice(0, count)).games, clock.speed);
    shown = count;
    soundChanges(games);
    showButton();
  }
  lastDraw = nowMs;
  render(grid, summary, games, replay.settings);
  renderMatrix(matrixRoot, games);
}

function restart(): void {
  clock = started(now(), clock.speed);
  rebuild();
  tick();
}

function togglePlay(): void {
  if (isFinished()) {
    restart();
    return;
  }
  clock = clock.pausedAt === null ? paused(clock, now()) : resumed(clock, now());
  if (clock.pausedAt === null) rebuild();
  showButton();
  tick();
}

function changeSpeed(): void {
  const speed = Number(speedSelect.value);
  if (!SPEEDS.includes(speed)) return;
  clock = withSpeed(clock, now(), speed);
  rebuild();
  tick();
}

function selectedGames(round: ReplayRound, params: URLSearchParams): readonly ReplayGame[] {
  const number = Number(params.get("game"));
  if (!Number.isInteger(number) || number < 1 || number > round.games.length) return round.games;
  allLink.href = `replay.html?round=${round.commit.slice(0, 7)}`;
  allLink.hidden = false;
  return [round.games[number - 1]];
}

function dateText(round: ReplayRound): string {
  const date = new Date(round.date);
  return Number.isNaN(date.getTime())
    ? round.date
    : `${date.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" })} JST`;
}

/** 回の選び。選ぶと、その回を再生する (URL の ?round= を変えて読み直す)。 */
function fillRoundSelect(rounds: readonly ReplayRound[], current: ReplayRound): void {
  roundSelect.replaceChildren(
    ...rounds.map((round, i) => {
      const option = document.createElement("option");
      option.value = round.commit.slice(0, 7);
      option.textContent = `${dateText(round)} · ${round.commit.slice(0, 7)}${i === 0 ? " (最新)" : ""}`;
      option.selected = round === current;
      return option;
    }),
  );
  roundSelect.addEventListener("change", () => {
    location.search = `?round=${encodeURIComponent(roundSelect.value)}`;
  });
}

function showRound(round: ReplayRound, count: number): void {
  const label = dateText(round);
  const commit = document.createElement("a");
  commit.href = `${REPO_URL}/commit/${round.commit}`;
  commit.target = "_blank";
  commit.rel = "noopener noreferrer";
  commit.textContent = round.commit.slice(0, 7);
  roundLine.replaceChildren(`${label} の総当たり · commit `, commit, ` · ${count} 局`);
}

async function load(params: URLSearchParams): Promise<void> {
  const response = await fetch(HISTORY_URL, { cache: "no-cache" });
  if (!response.ok) throw new Error(`履歴を読めない (HTTP ${response.status})`);
  const rounds = parseHistory(await response.json());
  const round = pickRound(rounds, params.get("round"));
  if (round === null) {
    roundLine.textContent = params.has("round")
      ? "この回は再生できない (棋譜を記録していない古い回か、履歴から落ちた回)"
      : "再生できる回がまだない (順位表をまだ一度も作っていない)";
    return;
  }
  const chosen = selectedGames(round, params);
  showRound(round, chosen.length);
  fillRoundSelect(rounds, round);
  replay = { round, games: chosen, settings: { thinkSeconds: guessThinkSeconds(chosen), limitSeconds: LIMIT_SECONDS } };
  restart();
}

function setUpControls(): void {
  for (const speed of SPEEDS) {
    const option = document.createElement("option");
    option.value = String(speed);
    option.textContent = speed === 1 ? "等速" : `${speed} 倍`;
    speedSelect.append(option);
  }
  speedSelect.value = String(DEFAULT_SPEED);
  speedSelect.addEventListener("change", changeSpeed);
  playButton.addEventListener("click", togglePlay);
  restartButton.addEventListener("click", restart);
}

/** 再生を始める。params は URL の引数 (?round=・?game=)。 */
export function startReplay(params: URLSearchParams): void {
  setUpControls();
  setNow(shownNowMs);
  setInterval(tick, TICK_MS);
  requestAnimationFrame(tickClocks);
  load(params).catch((error: unknown) => {
    roundLine.textContent = `再生できない: ${error instanceof Error ? error.message : String(error)}`;
  });
}
