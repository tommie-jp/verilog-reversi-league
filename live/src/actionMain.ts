// Pages のライブのページの、ブラウザの側。GitHub Actions で順位表の総当たりを打っている間、その様子を、
// 手元のライブのページ (main.ts) と同じ盤・優勢ゲージ・持ち時間の棒・音で映す。
//
// 仕組み: 順位表のワークフロー (league.yml) の対局のジョブが、ライブのサーバー (server/main.ts) を立てて
// トンネルで外に出し、その場所を Pages の live/current.json に書く。このページは current.json を読み、
// そこへ WebSocket でつなぐ。対局していなければ current.json に場所が無いので、そう知らせて再生のページへ案内する。
//
// トンネルの先は、参加者のコードを動かすジョブの中にある。届いた中身は shared/liveAction.ts で形を確かめ、
// 文字としてだけ描く。正式な結果ではなく、目安の表示。
import "../../league/site.css";
import "./style.css";
import { isRunFinished } from "../shared/actionsStatus.ts";
import { APP_VERSION } from "../shared/appVersion.ts";
import { parseCurrent, parseLiveMessage, type LiveTarget } from "../shared/liveAction.ts";
import type { GameSnapshot, Settings } from "../shared/progress.ts";
import { fetchActiveRun, fetchJobs, isRateLimited, renderJobs } from "./actionsStatus.ts";
import { byId } from "./dom.ts";
import { hostText } from "./hostText.ts";
import { renderMatrix } from "./liveMatrix.ts";
import { REPO_URL } from "./links.ts";
import { setUpMenu } from "./menu.ts";
import { setUpQr } from "./qr.ts";
import { setUpSound, setUpSoundChoices, setUpVolume, soundChanges } from "./sound.ts";
import { hasSecondsCountdown, render, tickClocks } from "./view.ts";

const CURRENT_URL = "./current.json";
// current.json を読み直す間隔。Pages は 10 分キャッシュさせるので、読むたびに URL に時刻を付ける
const CURRENT_POLL_MS = 20000;
const RETRY_MS = 5000;
// 続けてこの回数つながらなければ、対局が途中で止まったとみなして、つなぎ直す間隔を空ける
// (途中で止まると current.json が書き換わらず、閉じたトンネルの場所が残る)
const MAX_QUICK_RETRIES = 12;
const SLOW_RETRY_MS = 60000;
// 推定終了時刻の「あと N 分」を、手が進まなくても書き直す間隔。残りが 1 分を切った局があれば 1 秒ごと
const TICK_MS = 30000;
const SECOND_TICK_MS = 1000;
// トンネルにつながる前に、GitHub の API で実行とジョブの様子を読む間隔。ログインなしは 1 時間に 60 回までなので、
// 実行が無ければ 2 分ごと、始まっていれば 30 秒ごと、上限に近ければ 10 分ごと。つながっている間は読まない
const ACTIONS_IDLE_MS = 120000;
const ACTIONS_ACTIVE_MS = 30000;
const ACTIONS_SLOW_MS = 600000;

const grid = byId<HTMLElement>("live-grid-root");
const summary = byId<HTMLElement>("live-summary");
const status = byId<HTMLElement>("live-status");
const hostLine = byId<HTMLElement>("live-host");
const runLine = byId<HTMLElement>("action-run");
const matrixRoot = byId<HTMLElement>("live-matrix");
const jobsRoot = byId<HTMLElement>("action-jobs");

let target: LiveTarget | null = null;
// current.json を 1 回でも読めたか (読めるまでは「確かめているところ」のまま)
let isLoaded = false;
let socket: WebSocket | null = null;
// 続けてつながらなかった回数
let failures = 0;
// WebSocket がつながっているか
let isConnected = false;
// current.json にまだ場所が無いうちに、API で見つけた実行の番号
let startingRun: number | null = null;
let games: GameSnapshot[] = [];
let settings: Settings = { thinkSeconds: null, limitSeconds: null };

function link(href: string, text: string, external = false): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.textContent = text;
  if (external) {
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
  }
  return anchor;
}

function draw(): void {
  render(grid, summary, games, settings);
  renderMatrix(matrixRoot, games);
}

function showIdle(): void {
  runLine.replaceChildren(
    "いまは順位表の対局をしていない。終わった回は、",
    link("replay.html", "再生のページ"),
    "で同じ盤の動きを見られる。",
  );
  status.textContent = "";
  hostLine.textContent = "";
  summary.textContent = "";
  grid.replaceChildren();
  matrixRoot.replaceChildren();
  games = [];
}

function showRun(run: number): void {
  runLine.replaceChildren("GitHub Actions で対局中 · ", link(`${REPO_URL}/actions/runs/${run}`, `実行 ${run}`, true));
}

/** 実行は始まったが、まだライブのサーバーの場所が Pages に無いとき。 */
function showStarting(run: number): void {
  runLine.replaceChildren(
    "GitHub Actions で順位表の実行が始まった · ",
    link(`${REPO_URL}/actions/runs/${run}`, `実行 ${run}`, true),
    "。対局のジョブがライブのサーバーとトンネルを立てるまで (数分)、盤は映らない。下はジョブの様子で、30 秒ごとに読み直す。",
  );
}

function isAllFinished(): boolean {
  return games.length > 0 && games.every((game) => game.state === "finished");
}

function connect(to: LiveTarget): void {
  const opened = new WebSocket(to.socketUrl);
  socket = opened;
  opened.onopen = () => {
    failures = 0;
    isConnected = true;
    jobsRoot.replaceChildren();
    status.textContent = "つながっている。手が進むたびに書き換わる";
  };
  opened.onmessage = (event: MessageEvent<unknown>) => {
    if (socket !== opened || typeof event.data !== "string") return;
    const message = parseLiveMessage(event.data);
    if (message === null) return; // 形の違う知らせは捨てる
    games = message.games;
    settings = message.settings;
    hostLine.textContent = message.host === null ? "" : hostText(message.host);
    soundChanges(games);
    draw();
    if (isAllFinished()) status.textContent = "この回の対局は終わった。まもなく成績のページが新しくなる";
  };
  opened.onclose = () => {
    if (socket !== opened) return;
    socket = null;
    isConnected = false;
    // 対局が終わるとトンネルも閉じる。終わっていなければ、同じ場所へつなぎ直す
    failures += 1;
    const isStalled = failures > MAX_QUICK_RETRIES;
    if (isAllFinished()) status.textContent = "この回の対局は終わった。まもなく成績のページが新しくなる";
    else if (isStalled) status.textContent = "つながらない。対局が途中で止まったか、トンネルが切れた。1 分ごとにつなぎ直す";
    else status.textContent = "つながっていない (始まったばかりか、トンネルが切れた)。5 秒ごとにつなぎ直す";
    setTimeout(
      () => {
        if (socket === null && target !== null && target.socketUrl === to.socketUrl) connect(to);
      },
      isStalled ? SLOW_RETRY_MS : RETRY_MS,
    );
  };
}

function disconnect(): void {
  const old = socket;
  socket = null;
  isConnected = false;
  old?.close();
}

/** current.json を読み、ライブのサーバーの場所が変わっていれば、つなぎ直す。 */
async function refresh(): Promise<void> {
  let next: LiveTarget | null;
  try {
    const response = await fetch(`${CURRENT_URL}?t=${Date.now()}`, { cache: "no-store" });
    next = response.ok ? parseCurrent(await response.json()) : null;
  } catch {
    return; // 一時的に読めないだけなら、いまの表示のまま次を待つ
  }
  if (isLoaded && next?.socketUrl === target?.socketUrl) return;
  isLoaded = true;
  disconnect();
  failures = 0;
  target = next;
  startingRun = null;
  if (next === null) {
    showIdle();
    return;
  }
  showRun(next.run);
  connect(next);
}

/** 実行が始まったか、つながる前のジョブの様子を読んで描く。次に読むまでの間隔を返す。 */
async function pollActions(): Promise<number> {
  if (isConnected) {
    jobsRoot.replaceChildren();
    return ACTIONS_ACTIVE_MS;
  }
  let isLimited = false;
  let run = target?.run ?? startingRun;
  if (run === null) {
    const found = await fetchActiveRun();
    isLimited = found.isLimited;
    run = found.value;
  }
  if (run === null) {
    jobsRoot.replaceChildren();
    return isLimited ? ACTIONS_SLOW_MS : ACTIONS_IDLE_MS;
  }
  const jobs = await fetchJobs(run);
  isLimited ||= jobs.isLimited;
  const isFinished = isRunFinished(jobs.value);
  if (target === null) {
    if (isFinished) {
      // 場所が Pages に書かれないまま終わった (トンネルが張れなかった) か、終わって順位表が出た
      if (startingRun !== null) showIdle();
      startingRun = null;
      jobsRoot.replaceChildren();
      return ACTIONS_IDLE_MS;
    }
    if (startingRun === null) showStarting(run);
    startingRun = run;
  }
  renderJobs(jobsRoot, jobs.value, Date.now());
  if (isLimited) return ACTIONS_SLOW_MS;
  return isFinished ? ACTIONS_IDLE_MS : ACTIONS_ACTIVE_MS;
}

async function actionsLoop(): Promise<void> {
  let delay = ACTIONS_ACTIVE_MS;
  try {
    delay = await pollActions();
  } catch (error) {
    // 読めなくても、ライブの表示は続ける。上限に当たったら、間隔を空ける
    delay = isRateLimited(error) ? ACTIONS_SLOW_MS : ACTIONS_ACTIVE_MS;
  }
  setTimeout(() => void actionsLoop(), delay);
}

byId<HTMLElement>("live-version").textContent = `ver${APP_VERSION}`;
setUpSound(byId<HTMLButtonElement>("live-sound"));
setUpSoundChoices(byId<HTMLElement>("live-sound-choices"), byId<HTMLElement>("live-sound-status"));
setUpVolume(byId<HTMLInputElement>("live-volume"), byId<HTMLElement>("live-volume-value"));
setUpMenu(byId<HTMLDetailsElement>("live-menu"));
setUpQr(
  byId<HTMLButtonElement>("qr-open"),
  byId<HTMLDialogElement>("qr-dialog"),
  byId<HTMLImageElement>("qr-image"),
  byId<HTMLElement>("qr-url"),
);
let lastTick = 0;
setInterval(() => {
  const now = Date.now();
  if (games.length > 0 && (now - lastTick >= TICK_MS || hasSecondsCountdown(games))) {
    lastTick = now;
    draw();
  }
}, SECOND_TICK_MS);
requestAnimationFrame(tickClocks);
void refresh().then(() => actionsLoop());
setInterval(() => void refresh(), CURRENT_POLL_MS);
