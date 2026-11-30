// 音: ゲーム開始・黒の手・白の手・終了で鳴らす。音のファイルは使わず、Web Audio で作る。
// ブラウザは人が操作するまで音を出させないので、「音を出す」のボタンを押してから鳴る (押すと切り替わる)。
// つないだ直後に届く「いまの様子」では鳴らさず、そのあと変わった所 (局が始まった・手が進んだ・終わった) で鳴らす。
import type { Color, GameSnapshot } from "../shared/progress.ts";

const SOUND_KEY = "live-sound-on";
const SOUND_VOLUME = 0.18;
// 黒の手は低く、白の手は高く鳴らす (Hz)
const STONE_HZ: Readonly<Record<Color, number>> = { black: 330, white: 660 };
const START_NOTES = [523.25, 659.25, 783.99]; // ド・ミ・ソ
const END_NOTES = [523.25, 659.25, 783.99, 1046.5]; // ド・ミ・ソ・高いド

type Kind = "stone" | "start" | "end";

interface Heard {
  readonly state: string;
  readonly number: number;
  readonly key: string;
}

let audio: AudioContext | null = null;
let soundOn = false;
// 局ごとの、前に見た様子 (鳴らすかどうかを決めるのに使う)。null なら、まだ 1 度も見ていない
let heard: Map<number, Heard> | null = null;

function readSetting(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === "1";
  } catch {
    return false;
  }
}

function saveSetting(on: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, on ? "1" : "0");
  } catch {
    // 保存できなくても、このページの間は切り替わる
  }
}

/** 1 つの音を、start 秒あとから duration 秒鳴らす。 */
function tone(context: AudioContext, frequency: number, start: number, duration: number, type: OscillatorType, volume: number): void {
  const now = context.currentTime + start;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(now);
  oscillator.stop(now + duration + 0.02);
}

function play(kind: Kind, color: Color = "black"): void {
  if (!soundOn || audio === null || audio.state !== "running") return;
  const context = audio;
  if (kind === "stone") {
    tone(context, STONE_HZ[color], 0, 0.09, "triangle", SOUND_VOLUME);
  } else if (kind === "start") {
    START_NOTES.forEach((note, i) => tone(context, note, i * 0.09, 0.16, "square", SOUND_VOLUME * 0.5));
  } else {
    END_NOTES.forEach((note, i) =>
      tone(context, note, i * 0.12, i === END_NOTES.length - 1 ? 0.6 : 0.18, "square", SOUND_VOLUME * 0.5),
    );
  }
}

/** 前に見た様子と比べて、変わった所の音を鳴らす。手が同時にいくつ進んでも、1 局 1 つだけ鳴らす。 */
export function soundChanges(next: readonly GameSnapshot[]): void {
  const before = heard;
  heard = new Map(next.map((game, i) => [i, { state: game.state, number: game.number, key: `${game.black}|${game.white}` }]));
  if (before === null) return;
  next.forEach((game, i) => {
    const old = before.get(i);
    const same = old !== undefined && old.key === `${game.black}|${game.white}`;
    if (game.state === "finished" && (!same || old.state !== "finished")) {
      play("end");
    } else if (game.state === "playing" && (!same || old.state === "waiting" || game.number < old.number)) {
      play("start");
    } else if (same && game.state === "playing" && game.number > old.number) {
      // 手を打った側は、いまの手番の逆
      play("stone", game.toMove === "black" ? "white" : "black");
    }
  });
}

/** 「音を出す」のボタンを用意する。 */
export function setUpSound(button: HTMLButtonElement): void {
  const show = (): void => {
    button.textContent = soundOn ? "🔊 音を消す" : "🔇 音を出す";
    button.setAttribute("aria-pressed", String(soundOn));
  };
  button.addEventListener("click", async () => {
    soundOn = !soundOn;
    saveSetting(soundOn);
    if (soundOn) {
      try {
        audio = audio ?? new AudioContext();
        await audio.resume();
        play("stone", "black");
      } catch {
        soundOn = false;
        button.title = "このブラウザでは音を出せません";
      }
    }
    show();
  });
  // 前に音を出していたら、ボタンを「音を消す」にしておく。ブラウザは操作までは鳴らさないので、
  // 最初にページのどこかを押したときに音を出せる状態にする
  soundOn = readSetting();
  show();
  document.addEventListener(
    "pointerdown",
    () => {
      if (!soundOn || audio !== null) return;
      try {
        audio = new AudioContext();
        void audio.resume();
      } catch {
        soundOn = false;
        show();
      }
    },
    { once: true },
  );
}
