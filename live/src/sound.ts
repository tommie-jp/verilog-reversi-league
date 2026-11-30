// 音: ゲーム開始・黒の手・白の手・終了で鳴らす。チャイムと石の音は、音のファイルを使わず Web Audio で作る。
// ゲーム開始の音は、メニューの「声」で、チャイムか声 (VOICEVOX:ずんだもん・あまあま の「開始します」) を選べる。
// ブラウザは人が操作するまで音を出させないので、「音を出す」のボタンを押してから鳴る (押すと切り替わる)。
// つないだ直後に届く「いまの様子」では鳴らさず、そのあと変わった所 (局が始まった・手が進んだ・終わった) で鳴らす。
import type { Color, GameSnapshot } from "../shared/progress.ts";
import voiceUrl from "./assets/start-zundamon-amaama.wav";
import { hear, mergeStarts, parseStartSound, soundCues } from "./soundPlan.ts";
import type { Cue, HeardGames, StartSound } from "./soundPlan.ts";

const SOUND_KEY = "live-sound-on";
const START_SOUND_KEY = "live-start-sound";
const SOUND_VOLUME = 0.18;
const VOICE_VOLUME = 0.9;
// 黒の手は低く、白の手は高く鳴らす (Hz)
const STONE_HZ: Readonly<Record<Color, number>> = { black: 330, white: 660 };
const START_NOTES = [523.25, 659.25, 783.99]; // ド・ミ・ソ
const END_NOTES = [523.25, 659.25, 783.99, 1046.5]; // ド・ミ・ソ・高いド

let audio: AudioContext | null = null;
let soundOn = false;
// 局ごとの、前に見た様子 (鳴らすかどうかを決めるのに使う)。null なら、まだ 1 度も見ていない
let heard: HeardGames | null = null;
let startSound: StartSound = "chime";
// 声。読み込めたら入る。読み込めなければ null のままで、チャイムを鳴らす
let voice: AudioBuffer | null = null;
let voiceLoading: Promise<void> | null = null;
// 声が鳴り終わる時刻 (AudioContext の時刻)。それまでは、次の声を重ねない
let voiceEndsAt = 0;
let showVoiceStatus: (text: string) => void = () => {};

function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveSetting(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 保存できなくても、このページの間は切り替わる
  }
}

/** 声を選んでいれば、声のファイルを読み込む (1 度だけ)。読み込めなければ、メニューに理由を出す。 */
function ensureVoice(): Promise<void> {
  if (startSound === "chime" || audio === null) return Promise.resolve();
  const context = audio;
  voiceLoading ??= (async () => {
    try {
      const response = await fetch(voiceUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      voice = await context.decodeAudioData(await response.arrayBuffer());
      showVoiceStatus("");
    } catch (error) {
      voiceLoading = null;
      showVoiceStatus(`声を読み込めないので、チャイムを鳴らす (${String(error)})`);
    }
  })();
  return voiceLoading;
}

/** 声を鳴らす。前の声がまだ鳴っていれば、重ねない。 */
function speak(context: AudioContext, buffer: AudioBuffer): void {
  if (context.currentTime < voiceEndsAt) return;
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = VOICE_VOLUME;
  source.connect(gain).connect(context.destination);
  source.start();
  voiceEndsAt = context.currentTime + buffer.duration;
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

function play(cue: Cue): void {
  if (!soundOn || audio === null || audio.state !== "running") return;
  const context = audio;
  if (cue.kind === "stone") {
    tone(context, STONE_HZ[cue.color], 0, 0.09, "triangle", SOUND_VOLUME);
  } else if (cue.kind === "start" && startSound !== "chime" && voice !== null) {
    speak(context, voice);
  } else if (cue.kind === "start") {
    START_NOTES.forEach((note, i) => tone(context, note, i * 0.09, 0.16, "square", SOUND_VOLUME * 0.5));
  } else {
    END_NOTES.forEach((note, i) =>
      tone(context, note, i * 0.12, i === END_NOTES.length - 1 ? 0.6 : 0.18, "square", SOUND_VOLUME * 0.5),
    );
  }
}

/** 前に見た様子と比べて、変わった所の音を鳴らす。同時に始まった局の開始の音は、1 つだけ鳴らす。 */
export function soundChanges(next: readonly GameSnapshot[]): void {
  const cues = mergeStarts(soundCues(heard, next));
  heard = hear(next);
  cues.forEach(play);
}

/** メニューの「声」(局が始まるときの音の選び方) を用意する。選ぶと、その音を試しに鳴らす。 */
export function setUpStartSound(choices: HTMLElement, status: HTMLElement): void {
  showVoiceStatus = (text) => {
    status.textContent = text;
  };
  startSound = parseStartSound(readSetting(START_SOUND_KEY));
  const radios = [...choices.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  radios.forEach((radio) => {
    radio.checked = radio.value === startSound;
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      startSound = parseStartSound(radio.value);
      saveSetting(START_SOUND_KEY, startSound);
      const chosen = startSound;
      if (chosen === "chime") showVoiceStatus("");
      await ensureVoice();
      // 読み込みを待つ間に選び直されていたら、鳴らさない (選び直した側が鳴らす)
      if (startSound === chosen) play({ kind: "start" });
    });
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
    saveSetting(SOUND_KEY, soundOn ? "1" : "0");
    if (soundOn) {
      try {
        audio = audio ?? new AudioContext();
        await audio.resume();
        void ensureVoice();
        play({ kind: "stone", color: "black" });
      } catch {
        soundOn = false;
        button.title = "このブラウザでは音を出せません";
      }
    }
    show();
  });
  // 前に音を出していたら、ボタンを「音を消す」にしておく。ブラウザは操作までは鳴らさないので、
  // 最初にページのどこかを押したときに音を出せる状態にする
  soundOn = readSetting(SOUND_KEY) === "1";
  show();
  document.addEventListener(
    "pointerdown",
    () => {
      if (!soundOn || audio !== null) return;
      try {
        audio = new AudioContext();
        void audio.resume();
        void ensureVoice();
      } catch {
        soundOn = false;
        show();
      }
    },
    { once: true },
  );
}
