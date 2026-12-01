// 再生の時計。再生のどこにいるか (等速のときの秒) を、実時間から出す。
// 画面に触らないので、Node の試験 (test/replayEvents.test.ts) から呼べる。どの関数も、新しい時計を返す。

export interface ReplayClock {
  // 再生の 0 秒目にあたる時刻 (UNIX 時間の秒)。進み具合の行の時刻は、これを起点に作る
  readonly base: number;
  readonly speed: number;
  // 一時停止しているなら、止めた所 (等速のときの秒)。動いていれば null
  readonly pausedAt: number | null;
}

/** いま (now、UNIX 時間の秒) 再生のどこにいるか (等速のときの秒)。 */
export function position(clock: ReplayClock, now: number): number {
  return clock.pausedAt ?? Math.max(0, (now - clock.base) * clock.speed);
}

/** 行の時刻で、ここまでを見せる、という時刻。止めていれば止めた所。 */
export function cutoff(clock: ReplayClock, now: number): number {
  return clock.base + position(clock, now) / clock.speed;
}

export function started(now: number, speed: number): ReplayClock {
  return { base: now, speed, pausedAt: null };
}

export function paused(clock: ReplayClock, now: number): ReplayClock {
  return clock.pausedAt !== null ? clock : { ...clock, pausedAt: position(clock, now) };
}

/** 止めた所から動かす。起点をずらすので、行は作り直す。 */
export function resumed(clock: ReplayClock, now: number): ReplayClock {
  if (clock.pausedAt === null) return clock;
  return { base: now - clock.pausedAt / clock.speed, speed: clock.speed, pausedAt: null };
}

/** 速さを変える。いまの所はそのままにし、起点をずらす (行は作り直す)。止めていれば止めたまま。 */
export function withSpeed(clock: ReplayClock, now: number, speed: number): ReplayClock {
  const at = position(clock, now);
  return { base: now - at / speed, speed, pausedAt: clock.pausedAt };
}
