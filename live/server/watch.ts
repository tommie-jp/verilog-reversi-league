// 進み具合のファイル (league.run --progress が書く JSON Lines) を見張る。
import fs from "node:fs";
import * as core from "./core.ts";

// 進み具合のファイルに書き足しが無いかを見に行く間隔
const WATCH_MS = 300;

/** 書き足された分だけ読み、変わったら onChange(ここまでの行) を呼ぶ。止めるときは clearInterval に渡す。 */
export function follow(progressPath: string, onChange: (events: readonly core.ProgressEvent[]) => void): NodeJS.Timeout {
  let offset = 0;
  let rest = "";
  let events: core.ProgressEvent[] = [];
  function check(): void {
    let size: number;
    try {
      size = fs.statSync(progressPath).size;
    } catch {
      size = 0; // まだ無い
    }
    if (size < offset) {
      // 作り直された (打ち直した・次の対戦が始まった)。頭から読み直し、ページにも空になったことを知らせる
      offset = 0;
      rest = "";
      events = [];
      onChange(events);
    }
    if (size === offset) return;
    const buffer = Buffer.alloc(size - offset);
    const file = fs.openSync(progressPath, "r");
    try {
      fs.readSync(file, buffer, 0, buffer.length, offset);
    } finally {
      fs.closeSync(file);
    }
    offset = size;
    const split = core.splitLines(rest + buffer.toString("utf8"));
    rest = split.rest;
    events = [...events, ...split.events];
    onChange(events);
  }
  return setInterval(check, WATCH_MS);
}
