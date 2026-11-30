// 鳴らす音を決める所。画面にも音の仕組みにも触らないので、Node の試験 (test/sound.test.ts) から呼べる。
// 実際に鳴らすのは sound.ts。
import type { Color, GameSnapshot } from "../shared/progress.ts";

/** 局が始まるときの音の選び方。メニューの「声」で選ぶ。 */
export const START_SOUNDS = ["chime", "zundamon-amaama"] as const;
export type StartSound = (typeof START_SOUNDS)[number];
export const DEFAULT_START_SOUND: StartSound = "chime";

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
export function parseStartSound(value: string | null): StartSound {
  return START_SOUNDS.find((sound) => sound === value) ?? DEFAULT_START_SOUND;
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

/** 開始の音を 1 つにまとめる (同時に始まった局の声が重ならないように)。ほかの音はそのまま。 */
export function mergeStarts(cues: readonly Cue[]): Cue[] {
  const firstStart = cues.findIndex((cue) => cue.kind === "start");
  return cues.filter((cue, i) => cue.kind !== "start" || i === firstStart);
}
