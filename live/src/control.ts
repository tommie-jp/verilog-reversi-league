// 1 手の持ち時間の設定と打ち直し。サーバーが打ち直しを受け付けるとき (scripts/battle.sh から立てたとき) だけ出す。
// 「リセットして打ち直す」を押すと、確認のモーダルを出してから、サーバーに打ち直しを頼む。
import type { Message, Settings, Think } from "../shared/progress.ts";
import { byId } from "./dom.ts";

const form = byId<HTMLFormElement>("live-control");
const thinkInput = byId<HTMLInputElement>("live-think");
const thinkCi = byId<HTMLInputElement>("live-think-ci");
const status = byId<HTMLElement>("live-control-status");
const dialog = byId<HTMLDialogElement>("live-dialog");
const dialogText = byId<HTMLElement>("live-dialog-text");

// 持ち時間の欄を、人が触る前だけ、いまの設定で埋める
let touched = false;
let pending: Think | null = null;

function chosenThink(): Think | null {
  if (thinkCi.checked) return "ci";
  const value = Number(thinkInput.value);
  const max = Number(thinkInput.max);
  return Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

function thinkText(think: Think): string {
  return think === "ci" ? "CPU の設定のまま (CI と同じ)" : `1 手 ${think} 秒`;
}

async function requestRestart(think: Think): Promise<void> {
  status.textContent = "打ち直しを頼んでいる…";
  try {
    const response = await fetch("/api/restart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ think }),
    });
    const body = (await response.json()) as { ok: boolean; error?: string };
    status.textContent = body.ok
      ? `${thinkText(think)}で打ち直す。CPU を作り直してから始まる (数十秒かかる)`
      : `打ち直せなかった: ${body.error ?? response.status}`;
  } catch (error) {
    status.textContent = `打ち直せなかった (サーバーにつながらない): ${String(error)}`;
  }
}

/** 届いた中身に合わせて、設定の欄を出す・いまの設定で埋める。 */
export function showControl(message: Message, settings: Settings): void {
  if (!message.canRestart) return;
  form.hidden = false;
  thinkInput.max = String(message.maxThinkSeconds);
  if (touched) return;
  if (settings.thinkSeconds !== null) {
    thinkInput.value = String(Math.round(settings.thinkSeconds));
    thinkCi.checked = false;
  } else if (settings.limitSeconds !== null) {
    thinkCi.checked = true;
  }
  thinkInput.disabled = thinkCi.checked;
}

export function setUpControl(): void {
  thinkInput.addEventListener("input", () => {
    touched = true;
  });
  thinkCi.addEventListener("change", () => {
    touched = true;
    thinkInput.disabled = thinkCi.checked;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const think = chosenThink();
    if (think === null) {
      status.textContent = `持ち時間は 1〜${thinkInput.max} 秒にしてください`;
      return;
    }
    pending = think;
    dialogText.textContent = `${thinkText(think)}で、すべての局を最初から打ち直します。`;
    dialog.showModal();
  });
  dialog.addEventListener("close", () => {
    if (dialog.returnValue === "confirm" && pending !== null) void requestRestart(pending);
    pending = null;
  });
}
