// 鳴らす音を決める所。画面にも音の仕組みにも触らないので、Node の試験 (test/sound.test.ts) から呼べる。
// 実際に鳴らすのは sound.ts。
import type { Color, GameSnapshot } from "../shared/progress.ts";

/** 音の選び方。メニューの「声」で、イベント (開始・終了) ごとに選ぶ。 */
// 声の名前は、声のファイルの名前 (src/assets/<イベント>-<声>.wav) と同じ。声を足すときは、scripts/make-voice.sh にも足す
export const SOUND_CHOICES = ["chime", "zundamon-amaama", "metan-normal", "metan-amaama", "hau-normal"] as const;
export type SoundChoice = (typeof SOUND_CHOICES)[number];
/** メニューに出す名前。 */
export const SOUND_LABELS: Readonly<Record<SoundChoice, string>> = {
  chime: "チャイム",
  "zundamon-amaama": "ずんだもん（あまあま）",
  "metan-normal": "四国めたん（ノーマル）",
  "metan-amaama": "四国めたん（あまあま）",
  "hau-normal": "雨晴はう（ノーマル）",
};
export const DEFAULT_SOUND_CHOICE: SoundChoice = "chime";

/** 声を選べるイベント。石の音 (黒の手・白の手) は 1 秒ごとに鳴るので、声にしない。 */
export const VOICED_EVENTS = ["start", "end"] as const;
export type VoicedEvent = (typeof VOICED_EVENTS)[number];
export type SoundChoices = Readonly<Record<VoicedEvent, SoundChoice>>;

/** 音を決めるのに使う、局の様子の一部。 */
export type SoundGame = Pick<GameSnapshot, "state" | "number" | "toMove" | "black" | "white">;

export type Cue = { readonly kind: "start" } | { readonly kind: "end" } | { readonly kind: "stone"; readonly color: Color };

interface Heard {
  readonly state: string;
  readonly number: number;
  readonly key: string;
}

/** 局ごとの、前に見た様子。 */
export type HeardGames = ReadonlyMap<number, Heard>;

function pairKey(game: SoundGame): string {
  return `${game.black}|${game.white}`;
}

/** いまの様子を、次に比べるために覚える形にする。 */
export function hear(games: readonly SoundGame[]): HeardGames {
  return new Map(games.map((game, i) => [i, { state: game.state, number: game.number, key: pairKey(game) }]));
}

/** 保存してあった選び方を読む。知らない値や、保存が無いときは、チャイムにする。 */
export function parseSoundChoice(value: string | null): SoundChoice {
  return SOUND_CHOICES.find((choice) => choice === value) ?? DEFAULT_SOUND_CHOICE;
}

/**
 * イベントごとに保存してあった選び方を読む。
 * 保存が無いイベントは、前の版の選び方 (開始と終了で共通の 1 つ) を引き継ぐ。それも無ければチャイム。
 */
export function parseSoundChoices(saved: Readonly<Record<VoicedEvent, string | null>>, legacy: string | null): SoundChoices {
  return { start: parseSoundChoice(saved.start ?? legacy), end: parseSoundChoice(saved.end ?? legacy) };
}

/**
 * 前に見た様子と比べて、変わった所の音を決める。手が同時にいくつ進んでも、1 局 1 つだけ。
 * before が null (つないだ直後の「いまの様子」) なら、何も鳴らさない。
 */
export function soundCues(before: HeardGames | null, next: readonly SoundGame[]): Cue[] {
  if (before === null) return [];
  return next.flatMap((game, i): Cue[] => {
    const old = before.get(i);
    const same = old !== undefined && old.key === pairKey(game);
    if (game.state === "finished") {
      return !same || old.state !== "finished" ? [{ kind: "end" }] : [];
    }
    if (game.state !== "playing") return [];
    if (!same || old.state === "waiting" || game.number < old.number) return [{ kind: "start" }];
    // 手を打った側は、いまの手番の逆
    return game.number > old.number ? [{ kind: "stone", color: game.toMove === "black" ? "white" : "black" }] : [];
  });
}

/** 開始の音と終了の音を、それぞれ 1 つにまとめる (同時に始まった・終わった局の声が重ならないように)。石の音はそのまま。 */
export function mergeRepeats(cues: readonly Cue[]): Cue[] {
  return cues.filter((cue, i) => cue.kind === "stone" || cues.findIndex((other) => other.kind === cue.kind) === i);
}

/** 音量 (%) の最初の値と上限。メニューの「音量」のスライダーで変える。 */
export const DEFAULT_VOLUME = 100;
const MAX_VOLUME = 100;

/** 保存してあった音量 (%) を読む。0〜100 の整数にし、保存が無いか読めなければ最初の値にする。 */
export function parseVolume(value: string | null): number {
  if (value === null || value.trim() === "") return DEFAULT_VOLUME;
  const percent = Number(value);
  if (!Number.isFinite(percent)) return DEFAULT_VOLUME;
  return Math.min(MAX_VOLUME, Math.max(0, Math.round(percent)));
}

/** 音量 (%) を、音の大きさ (0〜1) にする。耳に聞こえる大きさとスライダーの動きを揃えるため、2 乗する。 */
export function volumeGain(percent: number): number {
  return (percent / MAX_VOLUME) ** 2;
}
