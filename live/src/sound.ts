// 音: ゲーム開始・黒の手・白の手・終了で鳴らす。チャイムと石の音は、音のファイルを使わず Web Audio で作る。
// ゲーム開始の音と終了の音は、メニューの「声」で、それぞれチャイムか声 (VOICEVOX:ずんだもん・あまあま の「開始します」「終了しました」) を選べる。
// ブラウザは人が操作するまで音を出させないので、「音を出す」のボタンを押してから鳴る (押すと切り替わる)。
// つないだ直後に届く「いまの様子」では鳴らさず、そのあと変わった所 (局が始まった・手が進んだ・終わった) で鳴らす。
import type { Color, GameSnapshot } from "../shared/progress.ts";
import endVoiceUrl from "./assets/end-zundamon-amaama.wav";
import startVoiceUrl from "./assets/start-zundamon-amaama.wav";
import { hear, mergeRepeats, parseSoundChoice, parseSoundChoices, soundCues, VOICED_EVENTS } from "./soundPlan.ts";
import type { Cue, HeardGames, SoundChoices, VoicedEvent } from "./soundPlan.ts";

const SOUND_KEY = "live-sound-on";
// イベントごとの音の選び方を覚える所
const CHOICE_KEYS: Readonly<Record<VoicedEvent, string>> = { start: "live-sound-start", end: "live-sound-end" };
// 前の版 (開始と終了で共通の 1 つを選んでいた) が覚えた所。イベントごとの保存が無いときに引き継ぐ
const LEGACY_CHOICE_KEY = "live-start-sound";
const SOUND_VOLUME = 0.18;
const VOICE_VOLUME = 0.9;
// 前の声が終わるのを待って鳴らす声は、この秒数より先になるなら鳴らさない (声が溜まり続けないように)
const MAX_VOICE_WAIT_SECONDS = 3;
// 声で鳴らす音と、そのファイル
const VOICE_URLS: Readonly<Record<VoicedEvent, string>> = { start: startVoiceUrl, end: endVoiceUrl };
// 黒の手は低く、白の手は高く鳴らす (Hz)
const STONE_HZ: Readonly<Record<Color, number>> = { black: 330, white: 660 };
const START_NOTES = [523.25, 659.25, 783.99]; // ド・ミ・ソ
const END_NOTES = [523.25, 659.25, 783.99, 1046.5]; // ド・ミ・ソ・高いド

let audio: AudioContext | null = null;
let soundOn = false;
// 局ごとの、前に見た様子 (鳴らすかどうかを決めるのに使う)。null なら、まだ 1 度も見ていない
let heard: HeardGames | null = null;
let choices: SoundChoices = { start: "chime", end: "chime" };
// 声。読み込めたら入る。読み込めなければ null のままで、チャイムを鳴らす
let voices: Readonly<Record<VoicedEvent, AudioBuffer>> | null = null;
let voiceLoading: Promise<void> | null = null;
// 声が鳴り終わる時刻 (AudioContext の時刻)。次の声は、このあとに続けて鳴らす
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

async function loadVoice(context: AudioContext, url: string): Promise<AudioBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return context.decodeAudioData(await response.arrayBuffer());
}

/** どれかのイベントで声を選んでいれば、声のファイルを読み込む (1 度だけ)。読み込めなければ、メニューに理由を出す。 */
function ensureVoice(): Promise<void> {
  if (VOICED_EVENTS.every((event) => choices[event] === "chime") || audio === null) return Promise.resolve();
  const context = audio;
  voiceLoading ??= (async () => {
    try {
      const [start, end] = await Promise.all([loadVoice(context, VOICE_URLS.start), loadVoice(context, VOICE_URLS.end)]);
      voices = { start, end };
      showVoiceStatus("");
    } catch (error) {
      voiceLoading = null;
      showVoiceStatus(`声を読み込めないので、チャイムを鳴らす (${String(error)})`);
    }
  })();
  return voiceLoading;
}

/** 声を鳴らす。前の声がまだ鳴っていれば、重ねずに、鳴り終わってから続けて鳴らす。 */
function speak(context: AudioContext, buffer: AudioBuffer): void {
  const startAt = Math.max(context.currentTime, voiceEndsAt);
  if (startAt - context.currentTime > MAX_VOICE_WAIT_SECONDS) return;
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = VOICE_VOLUME;
  source.connect(gain).connect(context.destination);
  source.start(startAt);
  voiceEndsAt = startAt + buffer.duration;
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
  } else if (choices[cue.kind] !== "chime" && voices !== null) {
    speak(context, voices[cue.kind]);
  } else if (cue.kind === "start") {
    START_NOTES.forEach((note, i) => tone(context, note, i * 0.09, 0.16, "square", SOUND_VOLUME * 0.5));
  } else {
    END_NOTES.forEach((note, i) =>
      tone(context, note, i * 0.12, i === END_NOTES.length - 1 ? 0.6 : 0.18, "square", SOUND_VOLUME * 0.5),
    );
  }
}

/** 前に見た様子と比べて、変わった所の音を鳴らす。同時に始まった局の開始の音・同時に終わった局の終了の音は、1 つだけ鳴らす。 */
export function soundChanges(next: readonly GameSnapshot[]): void {
  const cues = mergeRepeats(soundCues(heard, next));
  heard = hear(next);
  cues.forEach(play);
}

/** メニューの「声」(開始の音・終了の音の選び方) を用意する。選ぶと、その音を試しに鳴らす。 */
export function setUpSoundChoices(menu: HTMLElement, status: HTMLElement): void {
  showVoiceStatus = (text) => {
    status.textContent = text;
  };
  choices = parseSoundChoices(
    { start: readSetting(CHOICE_KEYS.start), end: readSetting(CHOICE_KEYS.end) },
    readSetting(LEGACY_CHOICE_KEY),
  );
  VOICED_EVENTS.forEach((event) => {
    const radios = [...menu.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="sound-${event}"]`)];
    radios.forEach((radio) => {
      radio.checked = radio.value === choices[event];
      radio.addEventListener("change", async () => {
        if (!radio.checked) return;
        const chosen = parseSoundChoice(radio.value);
        choices = { ...choices, [event]: chosen };
        saveSetting(CHOICE_KEYS[event], chosen);
        if (VOICED_EVENTS.every((other) => choices[other] === "chime")) showVoiceStatus("");
        await ensureVoice();
        // 読み込みを待つ間に選び直されていたら、鳴らさない (選び直した側が鳴らす)
        if (choices[event] === chosen) play({ kind: event });
      });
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
