// 盤の決まり。順位表のサイトの棋譜の再生と同じもの (league/replay.js) を使う。
// replay.js は、CommonJS (module.exports) があればそこに、無ければ globalThis.ReversiReplay に決まりを置く。
// Vite は、ビルドでは CommonJS として包み (default に入る)、開発中 (npm run dev) は包まずに読む (globalThis に置かれる)。
// どちらでも使えるよう、default を先に見て、無ければ globalThis を見る。
import * as replayModule from "../../league/replay.js";

export interface ReplayState {
  readonly board: readonly number[];
  readonly last: number; // 直前に打った升 (パスなら -1)
  readonly flipped: readonly number[]; // 直前の手で裏返った升
}

interface ReversiReplay {
  readonly BLACK: number;
  readonly WHITE: number;
  replay(moves: readonly string[]): ReplayState[];
  count(board: readonly number[]): { black: number; white: number };
}

function load(): ReversiReplay {
  const bundled = (replayModule as unknown as { default?: ReversiReplay }).default;
  const global = (globalThis as unknown as { ReversiReplay?: ReversiReplay }).ReversiReplay;
  const found = bundled?.replay ? bundled : global;
  if (!found) throw new Error("盤の決まり (league/replay.js) を読めません");
  return found;
}

export const rules = load();

/** 手ごとの、打ったあとの石の数 (shared/replayEvents.ts の DiscCounter)。合法でない手から先は返さない。 */
export function discCounts(moves: readonly string[]): { black: number; white: number }[] {
  return rules.replay(moves).slice(1).map((state) => rules.count(state.board));
}
