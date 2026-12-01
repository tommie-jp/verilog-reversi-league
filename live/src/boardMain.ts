// Pages の盤のページ (replay.html) の入口。順位表の局を盤で見るページで、再生とライブの 2 つの動き方がある。
//   - 再生 (replayMode.ts): 履歴の 1 回分を、打ったときの間合いで再生する
//   - ライブ (liveMode.ts): GitHub Actions で打っている最中の局を、トンネルごしに映す
// どちらで動くかは、開いたときに決める:
//   ?round=・?game= があれば再生、?live があればライブ。どちらも無ければ、いま CI が打っていればライブ、
//   打っていなければ一番新しい回の再生。
// 再生している間に CI が打ち始めても、勝手には切り替えない (見ている局が消えないように)。知らせを出すだけにする。
import "../../league/site.css";
import "./style.css";
import { APP_VERSION } from "../shared/appVersion.ts";
import { parseCurrent } from "../shared/liveAction.ts";
import { fetchActiveRun, isRateLimited } from "./actionsStatus.ts";
import { byId } from "./dom.ts";
import { startLive } from "./liveMode.ts";
import { setUpMenu } from "./menu.ts";
import { setUpQr } from "./qr.ts";
import { startReplay } from "./replayMode.ts";
import { setUpSound, setUpSoundChoices, setUpVolume } from "./sound.ts";

type Mode = "live" | "replay";

const CURRENT_URL = "./current.json";
// 再生している間に、CI が打ち始めたかを見る間隔。current.json は 30 秒ごと、
// GitHub の API (ログインなしは 1 時間に 60 回まで) は、その 4 回に 1 回 (2 分ごと)。上限に当たったら 10 分おく
const WATCH_MS = 30000;
const API_EVERY = 4;
const SLOW_WATCH_MS = 600000;

/** いま CI の順位表が打っているライブのサーバーがあるか (current.json に場所があるか)。 */
async function hasLiveServer(): Promise<boolean> {
  try {
    const response = await fetch(`${CURRENT_URL}?t=${Date.now()}`, { cache: "no-store" });
    return response.ok && parseCurrent(await response.json()) !== null;
  } catch {
    return false;
  }
}

/** 順位表のワークフローの実行が、まだ終わっていないか (トンネルを張る前の数分も含む)。 */
async function hasActiveRun(): Promise<boolean> {
  return (await fetchActiveRun()).value !== null;
}

async function chooseMode(params: URLSearchParams): Promise<Mode> {
  if (params.has("round") || params.has("game")) return "replay";
  if (params.has("live")) return "live";
  if (await hasLiveServer()) return "live";
  try {
    return (await hasActiveRun()) ? "live" : "replay";
  } catch {
    return "replay"; // 読めなければ、再生にする
  }
}

function showMode(mode: Mode): void {
  byId<HTMLElement>("live-part").hidden = mode !== "live";
  byId<HTMLElement>("replay-part").hidden = mode !== "replay";
  byId<HTMLElement>("replay-buttons").hidden = mode !== "replay";
}

/** 再生している間、CI が打ち始めたら「ライブを見る」の知らせを出す。出したら見るのをやめる。 */
function watchForLive(): void {
  const banner = byId<HTMLElement>("board-banner");
  let count = 0;
  const check = async (): Promise<void> => {
    count += 1;
    let delay = WATCH_MS;
    try {
      const isLive = (await hasLiveServer()) || (count % API_EVERY === 0 && (await hasActiveRun()));
      if (isLive) {
        banner.hidden = false;
        return;
      }
    } catch (error) {
      if (isRateLimited(error)) delay = SLOW_WATCH_MS;
    }
    setTimeout(() => void check(), delay);
  };
  setTimeout(() => void check(), WATCH_MS);
}

function setUpCommon(): void {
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
}

async function start(): Promise<void> {
  setUpCommon();
  const params = new URLSearchParams(location.search);
  const mode = await chooseMode(params);
  showMode(mode);
  if (mode === "live") {
    startLive();
    return;
  }
  startReplay(params);
  watchForLive();
}

void start();
