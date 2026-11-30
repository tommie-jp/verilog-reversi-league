// 進み具合のページの、鳴らす音を決める所 (src/soundPlan.ts) の試験。npm test (node --test) で動かす。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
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
} from "../src/soundPlan.ts";
import type { SoundGame } from "../src/soundPlan.ts";

function game(state: SoundGame["state"], number: number, toMove: SoundGame["toMove"] = "black", black = "a/x", white = "a/y"): SoundGame {
  return { state, number, toMove, black, white };
}

test("最初に届いた様子では、何も鳴らさない", () => {
  // Arrange
  const next = [game("playing", 3)];

  // Act
  const cues = soundCues(null, next);

  // Assert
  assert.deepEqual(cues, []);
});

test("待っていた局が始まると、開始の音を鳴らす", () => {
  const before = hear([game("waiting", 0)]);

  const cues = soundCues(before, [game("playing", 0)]);

  assert.deepEqual(cues, [{ kind: "start" }]);
});

test("打ち直しで手数が戻ると、開始の音を鳴らす", () => {
  const before = hear([game("playing", 12)]);

  const cues = soundCues(before, [game("playing", 0)]);

  assert.deepEqual(cues, [{ kind: "start" }]);
});

test("手が進むと、打った側 (いまの手番の逆) の石の音を鳴らす", () => {
  const before = hear([game("playing", 4)]);

  const cues = soundCues(before, [game("playing", 5, "white")]);

  assert.deepEqual(cues, [{ kind: "stone", color: "black" }]);
});

test("局が終わると、終了の音を 1 度だけ鳴らす", () => {
  const playing = hear([game("playing", 59)]);
  const finished = [game("finished", 60)];

  const first = soundCues(playing, finished);
  const second = soundCues(hear(finished), finished);

  assert.deepEqual(first, [{ kind: "end" }]);
  assert.deepEqual(second, []);
});

test("同時に始まった局の開始の音は、1 つにまとめる", () => {
  const before = hear([game("waiting", 0), game("waiting", 0), game("playing", 7)]);
  const next = [game("playing", 0), game("playing", 0), game("playing", 8, "white")];

  const cues = mergeRepeats(soundCues(before, next));

  assert.deepEqual(cues, [{ kind: "start" }, { kind: "stone", color: "black" }]);
});

test("同時に終わった局の終了の音は、1 つにまとめる。石の音はまとめない", () => {
  const before = hear([game("playing", 59), game("playing", 59), game("playing", 7), game("playing", 7)]);
  const next = [game("finished", 60), game("finished", 60), game("playing", 8, "white"), game("playing", 8, "white")];

  const cues = mergeRepeats(soundCues(before, next));

  assert.deepEqual(cues, [{ kind: "end" }, { kind: "stone", color: "black" }, { kind: "stone", color: "black" }]);
});

test("音の選び方は、知っている値だけを受け付け、ほかはチャイムにする", () => {
  assert.equal(parseSoundChoice("zundamon-amaama"), "zundamon-amaama");
  assert.equal(parseSoundChoice("chime"), "chime");
  assert.equal(parseSoundChoice(null), "chime");
  assert.equal(parseSoundChoice("../evil"), "chime");
});

test("開始と終了の音は、別々に選べる", () => {
  const choices = parseSoundChoices({ start: "zundamon-amaama", end: "chime" }, null);

  assert.deepEqual(choices, { start: "zundamon-amaama", end: "chime" });
});

test("イベントごとの保存が無ければ、前の版の選び方 (開始と終了で共通) を引き継ぐ", () => {
  const inherited = parseSoundChoices({ start: null, end: null }, "zundamon-amaama");
  const partly = parseSoundChoices({ start: "chime", end: null }, "zundamon-amaama");
  const nothing = parseSoundChoices({ start: null, end: null }, null);

  assert.deepEqual(inherited, { start: "zundamon-amaama", end: "zundamon-amaama" });
  assert.deepEqual(partly, { start: "chime", end: "zundamon-amaama" });
  assert.deepEqual(nothing, { start: "chime", end: "chime" });
});

test("選べる声は 4 つあり、どれも名前を持つ", () => {
  const voices = SOUND_CHOICES.filter((choice) => choice !== "chime");

  assert.deepEqual(voices, ["zundamon-amaama", "metan-normal", "metan-amaama", "hau-normal"]);
  for (const choice of SOUND_CHOICES) assert.ok(SOUND_LABELS[choice].length > 0, choice);
  assert.equal(parseSoundChoice("metan-amaama"), "metan-amaama");
});

test("選べる声には、開始と終了の声のファイルがある", () => {
  const assets = path.resolve(import.meta.dirname, "..", "src", "assets");

  for (const choice of SOUND_CHOICES.filter((each) => each !== "chime")) {
    for (const event of VOICED_EVENTS) {
      const file = path.join(assets, `${event}-${choice}.wav`);
      assert.ok(fs.existsSync(file), `${file} が無い`);
    }
  }
});

test("音量は 0〜100 の整数 (%) にし、保存が無いか読めなければ 100 にする", () => {
  assert.equal(DEFAULT_VOLUME, 100);
  assert.equal(parseVolume("80"), 80);
  assert.equal(parseVolume("0"), 0);
  assert.equal(parseVolume("33.6"), 34);
  assert.equal(parseVolume(null), 100);
  assert.equal(parseVolume(""), 100);
  assert.equal(parseVolume("abc"), 100);
});

test("音量が範囲の外なら、端に寄せる", () => {
  assert.equal(parseVolume("150"), 100);
  assert.equal(parseVolume("-5"), 0);
});

test("音量の大きさは、% の 2 乗にする (耳に聞こえる大きさと、スライダーの動きを揃える)", () => {
  assert.equal(volumeGain(100), 1);
  assert.equal(volumeGain(50), 0.25);
  assert.equal(volumeGain(0), 0);
});
