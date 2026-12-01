// 音: ゲーム開始・黒の手・白の手・終了で鳴らす。チャイムと石の音は、音のファイルを使わず Web Audio で作る。
// ゲーム開始の音と終了の音は、メニューの「声」で、それぞれチャイムか声 (VOICEVOX のキャラクターの「開始します」「終了しました」) を選べる。
// どの音も、メニューの「音量」のスライダーで決めた大きさで鳴らす (すべての音を 1 つの音量のつまみに通す)。
// ブラウザは人が操作するまで音を出させないので、「音を出す」のボタンを押してから鳴る (押すと切り替わる)。
// iPhone の Safari のための手当て (どれも、ほかのブラウザでは何もしない):
//   - 消音モードの間も鳴らす (Audio Session API の type を "playback" にする)。消音モードのままだと、Web Audio は黙る
//   - 音を使えるようにするのは、指を離したとき (touchend・click)。指を置いたとき (pointerdown) では許されない
//   - 画面を消す・ほかのアプリに移ると、音が「中断」になる。ページに戻ったときと、次に触ったときに再開する
// つないだ直後に届く「いまの様子」では鳴らさず、そのあと変わった所 (局が始まった・手が進んだ・終わった) で鳴らす。
import type { Color, GameSnapshot } from "../shared/progress.ts";
import {
  DEFAULT_VOLUME,
  hear,
  mergeRepeats,
  parseSoundChoice,
  parseSoundChoices,
  parseVolume,
  SOUND_CHOICES,
  SOUND_LABELS,
  soundCues,
  VOICED_EVENTS,
  volumeGain,
} from "./soundPlan.ts";
import type { Cue, HeardGames, SoundChoice, SoundChoices, VoicedEvent } from "./soundPlan.ts";

const SOUND_KEY = "live-sound-on";
// イベントごとの音の選び方を覚える所
const CHOICE_KEYS: Readonly<Record<VoicedEvent, string>> = { start: "live-sound-start", end: "live-sound-end" };
// 前の版 (開始と終了で共通の 1 つを選んでいた) が覚えた所。イベントごとの保存が無いときに引き継ぐ
const LEGACY_CHOICE_KEY = "live-start-sound";
// 音量 (%) を覚える所
const VOLUME_KEY = "live-sound-volume";
const SOUND_VOLUME = 0.18;
const VOICE_VOLUME = 0.9;
// 前の声が終わるのを待って鳴らす声は、この秒数より先になるなら鳴らさない (声が溜まり続けないように)
const MAX_VOICE_WAIT_SECONDS = 3;
// 声のファイル。名前は <イベント>-<声>.wav (scripts/make-voice.sh が作る)
const VOICE_URLS = import.meta.glob<string>("./assets/*.wav", { eager: true, query: "?url", import: "default" });
// 黒の手は低く、白の手は高く鳴らす (Hz)
const STONE_HZ: Readonly<Record<Color, number>> = { black: 330, white: 660 };
const START_NOTES = [523.25, 659.25, 783.99]; // ド・ミ・ソ
const END_NOTES = [523.25, 659.25, 783.99, 1046.5]; // ド・ミ・ソ・高いド

let audio: AudioContext | null = null;
// すべての音を通す、音量のつまみ。audio と一緒に作る
let master: GainNode | null = null;
let volume = DEFAULT_VOLUME;
let soundOn = false;
// 局ごとの、前に見た様子 (鳴らすかどうかを決めるのに使う)。null なら、まだ 1 度も見ていない
let heard: HeardGames | null = null;
let choices: SoundChoices = { start: "chime", end: "chime" };
// 読み込めた声と、読み込んでいる最中の声 (どちらも声のファイルの名前で引く)。読み込めていない声の代わりには、チャイムを鳴らす
let voiceBuffers: ReadonlyMap<string, AudioBuffer> = new Map();
// 読み込みの結果は、読み込めたら null、読み込めなければその理由
let voiceLoads: ReadonlyMap<string, Promise<string | null>> = new Map();
// メニューで選んだ回数。試しに鳴らすのを、最後に選んだ分だけにするのに使う
let choiceTurn = 0;
// 声が鳴り終わる時刻 (AudioContext の時刻)。次の声は、このあとに続けて鳴らす
let voiceEndsAt = 0;
let showVoiceStatus: (text: string) => void = () => {};
// 音を鳴らせる状態 (AudioContext の state) が変わったときに呼ぶ。「音を出す」のボタンの文字を合わせるのに使う
let onAudioState: () => void = () => {};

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

/** iPhone の Safari で、消音モードの間も鳴らす。Audio Session API の無いブラウザでは何もしない。 */
function preferPlayback(): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session === undefined) return;
  try {
    session.type = "playback";
  } catch {
    // 決められなくても、消音モードでなければ鳴る
  }
}

/** 音を鳴らす仕組み (AudioContext) と音量のつまみを、まだ無ければ作る。 */
function openAudio(): AudioContext {
  if (audio === null) preferPlayback();
  const isNew = audio === null;
  const context = audio ?? new AudioContext();
  audio = context;
  if (isNew) context.addEventListener("statechange", () => onAudioState());
  if (master === null) {
    master = context.createGain();
    master.gain.value = volumeGain(volume);
    master.connect(context.destination);
  }
  return context;
}

/** 音の出口。音量のつまみがあればそこへ、無ければそのままスピーカーへ。 */
function outputOf(context: AudioContext): AudioNode {
  return master ?? context.destination;
}

function voiceKey(event: VoicedEvent, choice: SoundChoice): string {
  return `./assets/${event}-${choice}.wav`;
}

async function loadVoice(context: AudioContext, key: string): Promise<void> {
  const url = VOICE_URLS[key];
  if (url === undefined) throw new Error(`${key} が無い`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = await context.decodeAudioData(await response.arrayBuffer());
  voiceBuffers = new Map([...voiceBuffers, [key, buffer]]);
}

/** いま選んでいる声のファイルを読み込む (声ごとに 1 度だけ)。読み込めなければ、メニューに理由を出す。 */
async function ensureVoice(): Promise<void> {
  if (audio === null) return;
  const context = audio;
  const keys = VOICED_EVENTS.filter((event) => choices[event] !== "chime").map((event) => voiceKey(event, choices[event]));
  const results = await Promise.all(
    keys.map((key) => {
      const running = voiceLoads.get(key);
      if (running !== undefined) return running;
      const load = loadVoice(context, key).then(
        () => null,
        (error: unknown) => {
          // 次に選んだときに、もう一度読み込めるようにする
          voiceLoads = new Map([...voiceLoads].filter(([each]) => each !== key));
          return String(error);
        },
      );
      voiceLoads = new Map([...voiceLoads, [key, load]]);
      return load;
    }),
  );
  const failure = results.find((result) => result !== null);
  showVoiceStatus(failure === undefined ? "" : `声を読み込めないので、チャイムを鳴らす (${failure})`);
}

/** 声を鳴らす。前の声がまだ鳴っていれば、重ねずに、鳴り終わってから続けて鳴らす。 */
function speak(context: AudioContext, buffer: AudioBuffer): void {
  const startAt = Math.max(context.currentTime, voiceEndsAt);
  if (startAt - context.currentTime > MAX_VOICE_WAIT_SECONDS) return;
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = VOICE_VOLUME;
  source.connect(gain).connect(outputOf(context));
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
  oscillator.connect(gain).connect(outputOf(context));
  oscillator.start(now);
  oscillator.stop(now + duration + 0.02);
}

function play(cue: Cue): void {
  if (!soundOn || audio === null || audio.state !== "running") return;
  const context = audio;
  if (cue.kind === "stone") {
    tone(context, STONE_HZ[cue.color], 0, 0.09, "triangle", SOUND_VOLUME);
    return;
  }
  const voice = voiceBuffers.get(voiceKey(cue.kind, choices[cue.kind]));
  if (voice !== undefined) {
    speak(context, voice);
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
    const select = menu.querySelector<HTMLSelectElement>(`select[name="sound-${event}"]`);
    if (select === null) throw new Error(`メニューに sound-${event} の選択がありません`);
    select.replaceChildren(...SOUND_CHOICES.map((choice) => new Option(SOUND_LABELS[choice], choice)));
    select.value = choices[event];
    select.addEventListener("change", async () => {
      const chosen = parseSoundChoice(select.value);
      choices = { ...choices, [event]: chosen };
      saveSetting(CHOICE_KEYS[event], chosen);
      choiceTurn += 1;
      const turn = choiceTurn;
      await ensureVoice();
      // 読み込みを待つ間に選び直されていたら、鳴らさない (最後に選んだ側が鳴らす)
      if (turn === choiceTurn) play({ kind: event });
    });
  });
}

/** メニューの「音量」のスライダーを用意する。動かすと音量が変わり、手を離すと試しに音を 1 つ鳴らす。 */
export function setUpVolume(slider: HTMLInputElement, value: HTMLElement): void {
  volume = parseVolume(readSetting(VOLUME_KEY));
  slider.value = String(volume);
  value.textContent = `${volume}%`;
  slider.addEventListener("input", () => {
    volume = parseVolume(slider.value);
    value.textContent = `${volume}%`;
    if (master !== null) master.gain.value = volumeGain(volume);
  });
  slider.addEventListener("change", () => {
    saveSetting(VOLUME_KEY, String(volume));
    play({ kind: "stone", color: "black" });
  });
}

/** 「音を出す」のボタンを用意する。 */
export function setUpSound(button: HTMLButtonElement): void {
  // 「音を消す」と出すのは、実際に鳴らせるときだけ。前に音を出していても、ブラウザは画面に触れるまで
  // 鳴らさないので、それまでは「音を出す」と出し、押したら (1 回で) 鳴らす
  const isAudible = (): boolean => soundOn && audio?.state === "running";
  const show = (): void => {
    button.textContent = isAudible() ? "🔊 音を消す" : "🔇 音を出す";
    button.setAttribute("aria-pressed", String(isAudible()));
  };
  onAudioState = show;
  button.addEventListener("click", async () => {
    soundOn = !isAudible();
    saveSetting(SOUND_KEY, soundOn ? "1" : "0");
    if (soundOn) {
      try {
        await openAudio().resume();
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
  // ページのどこかを触ったときに音を出せる状態にする (中断から戻すのも、ここでする)
  soundOn = readSetting(SOUND_KEY) === "1";
  show();
  const wake = (event: Event): void => {
    // ボタンを押したときは、ボタンの側で鳴らす (ここで先に鳴らすと、続く click が「消す」に働く)
    if (event.target instanceof Node && button.contains(event.target)) return;
    if (!soundOn || audio?.state === "running") return;
    try {
      const isNew = audio === null;
      void openAudio().resume();
      if (isNew) void ensureVoice();
    } catch {
      soundOn = false;
      show();
    }
  };
  // iPhone の Safari は、指を離したとき (touchend・click) にだけ音を許す
  for (const type of ["touchend", "click", "keydown"] as const) document.addEventListener(type, wake, { passive: true });
  // 画面を消した・ほかのアプリに移ったあとで戻ったら、中断した音を再開する (許されなければ、次に触ったときに再開する)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && soundOn && audio !== null && audio.state !== "running") {
      void audio.resume().catch(() => {});
    }
  });
}
