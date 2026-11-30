// 進み具合のページの、ブラウザの側。サーバー (server/main.ts) が WebSocket で押し出す局ごとの様子を、
// 届くたびに描き直す。ブラウザの側から読み直しには行かない。
import "../../league/site.css";
import "./style.css";
import { APP_VERSION } from "../shared/appVersion.ts";
import type { GameSnapshot, HostInfo, Message, Settings } from "../shared/progress.ts";
import { setUpControl, showControl } from "./control.ts";
import { byId } from "./dom.ts";
import { setUpMenu } from "./menu.ts";
import { setUpSound, setUpSoundChoices, setUpVolume, soundChanges } from "./sound.ts";
import { hasSecondsCountdown, render, tickClocks } from "./view.ts";

const RETRY_MS = 5000;
// 推定終了時刻の「あと N 分」を、手が進まなくても書き直す間隔。残りが 1 分を切った局があれば、秒で数えるので 1 秒ごと
const TICK_MS = 30000;
const SECOND_TICK_MS = 1000;
// サーバーが埋めるページの版の形。開発中 (npm run dev) は埋まらないので、読み直しの見比べはしない
const PAGE_HASH_PATTERN = /^[0-9a-f]{12}$/;

const grid = byId<HTMLElement>("live-grid-root");
const summary = byId<HTMLElement>("live-summary");
const status = byId<HTMLElement>("live-status");
const hostLine = byId<HTMLElement>("live-host");
const pageHash = document.querySelector<HTMLMetaElement>('meta[name="live-page-hash"]')?.content ?? "";

let games: GameSnapshot[] = [];
let settings: Settings = { thinkSeconds: null, limitSeconds: null };

/** 対局を動かしている PC の情報を、1 行にする。 */
function hostText(host: HostInfo): string {
  const gib = host.memoryBytes / 2 ** 30;
  const parts = [
    `PC: ${host.name}`,
    `CPU: ${host.cpu} × ${host.cores}`,
    ...(host.bogomips !== null ? [`BogoMIPS ${host.bogomips.toFixed(0)}`] : []),
    `メモリ ${gib >= 10 ? gib.toFixed(0) : gib.toFixed(1)} GiB`,
    host.os,
  ];
  return parts.join(" · ");
}

function draw(): void {
  render(grid, summary, games, settings);
}

function connect(): void {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${scheme}://${location.host}/ws`);
  socket.onopen = () => {
    status.textContent = "つながっている。手が進むたびに書き換わる";
  };
  socket.onmessage = (event: MessageEvent<string>) => {
    const message = JSON.parse(event.data) as Message;
    // サーバーが新しくなっていたら (版が違えば)、ページを読み直して新しい HTML と JavaScript にする
    if (PAGE_HASH_PATTERN.test(pageHash) && message.pageHash && message.pageHash !== pageHash) {
      location.reload();
      return;
    }
    games = message.games;
    settings = message.settings;
    if (message.host) hostLine.textContent = hostText(message.host);
    soundChanges(games);
    draw();
    showControl(message, settings);
  };
  socket.onclose = () => {
    status.textContent = "つながっていない (対局が終わったか、scripts/battle.sh が止まった)。5 秒ごとにつなぎ直す";
    setTimeout(connect, RETRY_MS);
  };
}

byId<HTMLElement>("live-version").textContent = `ver${APP_VERSION}`;
setUpSound(byId<HTMLButtonElement>("live-sound"));
setUpSoundChoices(byId<HTMLElement>("live-sound-choices"), byId<HTMLElement>("live-sound-status"));
setUpVolume(byId<HTMLInputElement>("live-volume"), byId<HTMLElement>("live-volume-value"));
setUpMenu(byId<HTMLDetailsElement>("live-menu"));
setUpControl();
let lastTick = 0;
setInterval(() => {
  const now = Date.now();
  if (now - lastTick >= TICK_MS || hasSecondsCountdown(games)) {
    lastTick = now;
    draw();
  }
}, SECOND_TICK_MS);
requestAnimationFrame(tickClocks);
connect();
