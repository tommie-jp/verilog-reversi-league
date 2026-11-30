// サーバー (server/) とブラウザ (src/) の両方が使う、進み具合の形。
// サーバーは進み具合のファイル (league.run --progress が書く JSON Lines) からこの形を作り、WebSocket で送る。

export const STATE_WAITING = "waiting";
export const STATE_PLAYING = "playing";
export const STATE_FINISHED = "finished";

export type GameState = typeof STATE_WAITING | typeof STATE_PLAYING | typeof STATE_FINISHED;
export type Color = "black" | "white";

export interface Game {
  readonly black: string;
  readonly white: string;
  readonly state: GameState;
  readonly number: number; // 打ち終わった手の数 (パスも数える)
  readonly moves: readonly string[];
  readonly blackDiscs: number;
  readonly whiteDiscs: number;
  readonly depths: Readonly<Record<Color, number | null>>;
  readonly winner: string;
  readonly reason: string;
  // 局の始まり・最初の手・直前の手を書いた時刻 (UNIX 時間の秒)
  readonly startedAt: number | null;
  readonly firstMoveAt: number | null;
  readonly lastMoveAt: number | null;
  // 局の終わりを書いた時刻。終わっていなければ null
  readonly endedAt: number | null;
  // 手番の側と、その側が考え始めた時刻 (局の始まりか、直前の手の時刻)。終わった局は null
  readonly toMove: Color | null;
  readonly turnStartedAt: number | null;
  // 考えた時間を数えた手の、実時間の合計とシミュレーションの時間の合計 (秒)。持ち時間の減り方を合わせるのに使う
  readonly realSeconds: number;
  readonly simSeconds: number;
}

export interface GameSnapshot extends Game {
  readonly estimatedEnd: number | null;
  // 対戦時間 (秒)。局の始まりから終わりまで。終わっていないか、時刻が分からなければ null
  readonly duration: number | null;
  // 実時間の 1 秒が、シミュレーションの何秒にあたるかの逆数 (実時間 / シミュレーションの時間)。分からなければ null
  readonly realPerSim: number | null;
}

/** 1 手の持ち時間。thinkSeconds が null なら CPU の設定のまま。古い行からは、どちらも null。 */
export interface Settings {
  readonly thinkSeconds: number | null;
  readonly limitSeconds: number | null;
}

/** 進み具合 (サーバーが進み具合のファイルから作る分)。 */
export interface Progress {
  readonly games: GameSnapshot[];
  readonly settings: Settings;
}

/** 対局を動かしている PC の情報。 */
export interface HostInfo {
  readonly name: string; // PC 名
  readonly cpu: string; // CPU の型番
  readonly cores: number; // 論理 CPU の数
  readonly bogomips: number | null; // Linux の /proc/cpuinfo から。読めなければ null
  readonly memoryBytes: number;
  readonly os: string;
}

/** WebSocket でブラウザへ送る中身。 */
export interface Message extends Progress {
  // 対局を動かしている PC
  readonly host: HostInfo;
  // 打ち直しを受け付けるか (scripts/battle.sh から立てたときだけ)
  readonly canRestart: boolean;
  readonly maxThinkSeconds: number;
  // ページの版 (配っているページの中身から作る)。開いたままのページの版と違えば、ページが読み直す
  readonly pageHash: string;
}

/** 打ち直すときの 1 手の持ち時間。"ci" は CPU の設定のまま (CI と同じ)。 */
export type Think = "ci" | number;

// ページから打ち直しを頼むときの、1 手の持ち時間の上限 (秒)。CPU のパラメータ THINK_CLOCKS は 32 ビットの
// 符号付き整数なので、27 MHz で 79 秒 (21.33 億クロック) まで。80 秒だと 21.6 億で溢れる
export const MAX_THINK_SECONDS = 79;
