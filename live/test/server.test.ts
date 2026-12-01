// 進み具合のページのサーバー (server/) の試験。npm test (node --test) で動かす。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { APP_VERSION } from "../shared/appVersion.ts";
import * as core from "../server/core.ts";
import { hostInfo, parseBogomips } from "../server/host.ts";
import { createServer } from "../server/main.ts";

// 握手の返事 ({ head }) か、押し出された様子 ({ games })
interface Message {
  head?: string;
  games?: core.GameSnapshot[];
}

const CLIENT_KEY = "dGhlIHNhbXBsZSBub25jZQ==";
const PAIRS = { event: "pairs", pairs: [["alice/a", "alice/b"], ["alice/b", "alice/a"]], at: 0 };

function move(
  game: number,
  number: number,
  color: string,
  name: string,
  black: number,
  white: number,
  depth: number | null,
  at: number,
): core.ProgressEvent {
  return { event: "move", game, number, color, move: name, black_discs: black, white_discs: white, depth, at };
}

test("握手の返事は RFC 6455 の例と同じ", () => {
  assert.equal(core.acceptKey(CLIENT_KEY), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});

test("短い文字のフレームは RFC 6455 の例と同じ", () => {
  assert.deepEqual(core.textFrame("Hello"), Buffer.concat([Buffer.from([0x81, 0x05]), Buffer.from("Hello")]));
});

test("長さで、フレームの長さの書き方が変わる", () => {
  const medium = core.textFrame("a".repeat(126));
  assert.deepEqual([...medium.subarray(0, 4)], [0x81, 126, 0, 126]);
  const long = core.textFrame("a".repeat(70000));
  assert.deepEqual([...long.subarray(0, 2)], [0x81, 127]);
  assert.equal(long.readBigUInt64BE(2), 70000n);
  assert.equal(long.length, 10 + 70000);
});

test("閉じる知らせを見分ける", () => {
  assert.equal(core.isCloseFrame(Buffer.from([0x88, 0x80, 1, 2, 3, 4])), true);
  assert.equal(core.isCloseFrame(Buffer.from([0x81, 0x80])), false);
});

test("書きかけの最後の行は残し、壊れた行は飛ばす", () => {
  const { events, rest } = core.splitLines('{"event":"a"}\nこわれた\n{"event":"b"}\n{"event":"c');
  assert.deepEqual(events.map((event) => event.event), ["a", "b"]);
  assert.equal(rest, '{"event":"c');
});

test("まだ始まっていない局は待ち、手が進むと対局中、終わると終わり", () => {
  const games = core.summarize([
    PAIRS,
    move(0, 1, "black", "f5", 4, 1, 7, 100),
    move(0, 2, "white", "pass", 4, 1, null, 130),
    { event: "end", game: 1, winner: "white", reason: "normal", black_discs: 20, white_discs: 44, at: 140 },
  ]);
  assert.equal(games[0].state, core.STATE_PLAYING);
  assert.deepEqual(games[0].moves, ["f5", "pass"]);
  assert.deepEqual(games[0].depths, { black: 7, white: null });
  assert.equal(games[1].state, core.STATE_FINISHED);
  assert.equal(games[1].whiteDiscs, 44);
  assert.equal(core.summarize([PAIRS])[1].state, core.STATE_WAITING);
});

test("推定終了時刻は、ここまでの 1 手あたりの時間に空きの升の数を掛ける", () => {
  // 100 秒目と 130 秒目に 1 手ずつ → 1 手 30 秒。空きは 64 - 6 = 58 升
  const games = core.summarize([PAIRS, move(0, 1, "black", "f5", 4, 1, null, 100), move(0, 2, "white", "f6", 3, 3, null, 130)]);
  assert.equal(core.estimatedEnd(games[0]), 130 + 30 * 58);
  assert.equal(core.estimatedEnd(games[1]), null);
  assert.equal(core.snapshot(games)[0].estimatedEnd, 130 + 30 * 58);
});

test("局の始まりの時刻があれば、推定終了時刻は 1 手目から出る", () => {
  // 100 秒目に始まり、130 秒目に 1 手 → 1 手 30 秒。空きは 64 - 5 = 59 升
  const games = core.summarize([PAIRS, { event: "start", game: 0, at: 100 }, move(0, 1, "black", "f5", 4, 1, null, 130)]);
  assert.equal(core.estimatedEnd(games[0]), 130 + 30 * 59);
});

test("始まった局は、手番の側と考え始めた時刻を持つ", () => {
  const started = core.summarize([PAIRS, { event: "start", game: 0, at: 100 }]);
  assert.equal(started[0].state, core.STATE_PLAYING);
  assert.equal(started[0].toMove, "black");
  assert.equal(started[0].turnStartedAt, 100);
  const moved = core.summarize([PAIRS, { event: "start", game: 0, at: 100 }, move(0, 1, "black", "f5", 4, 1, null, 130)]);
  assert.equal(moved[0].toMove, "white");
  assert.equal(moved[0].turnStartedAt, 130);
  const ended = core.applyEvent(moved, { event: "end", game: 0, winner: "black", reason: "normal", black_discs: 40, white_discs: 24 });
  assert.equal(ended[0].toMove, null);
});

test("実時間とシミュレーションの時間の比を、考えた時間を数えた手から出す", () => {
  // 実時間 15 秒でシミュレーションの 10 秒 → 1.5。まだ数えていない局は、全部の局を合わせた比を使う
  const events = [
    PAIRS,
    { event: "start", game: 0, at: 100 },
    { ...move(0, 1, "black", "f5", 4, 1, 9, 115), time_us: 10_000_000 },
    { event: "start", game: 1, at: 100 },
  ];
  const games = core.snapshot(core.summarize(events));
  assert.equal(games[0].realPerSim, 1.5);
  assert.equal(games[1].realPerSim, 1.5);
  assert.equal(core.snapshot(core.summarize([PAIRS]))[0].realPerSim, null);
});

test("対戦時間は、局の始まりから終わりまで。終わっていなければ null", () => {
  const events = [
    PAIRS,
    { event: "start", game: 0, at: 100 },
    move(0, 1, "black", "f5", 4, 1, null, 130),
    { event: "end", game: 0, winner: "black", reason: "normal", black_discs: 40, white_discs: 24, at: 233 },
  ];
  const games = core.snapshot(core.summarize(events));
  assert.equal(games[0].duration, 133);
  assert.equal(games[0].endedAt, 233);
  assert.equal(games[1].duration, null);
  // 局の始まりの時刻が無い古い行は、最初の手から数える
  const old = core.summarize([PAIRS, move(0, 1, "black", "f5", 4, 1, null, 130), { event: "end", game: 0, winner: "black", reason: "normal", black_discs: 40, white_discs: 24, at: 190 }]);
  assert.equal(core.duration(old[0]), 60);
});

test("1 手の持ち時間を pairs の行から取り出す", () => {
  const events = [{ ...PAIRS, think_seconds: 60, limit_seconds: 90 }];
  assert.deepEqual(core.message(events).settings, { thinkSeconds: 60, limitSeconds: 90 });
  assert.deepEqual(core.settingsOf([PAIRS]), { thinkSeconds: null, limitSeconds: null });
  assert.deepEqual(core.settingsOf([{ ...PAIRS, think_seconds: "60", limit_seconds: -1 }]), {
    thinkSeconds: null,
    limitSeconds: null,
  });
});

test("打ち直しの頼みは、1〜79 秒の整数か ci だけを受け付ける", () => {
  assert.equal(core.parseRestart('{"think": 60}'), 60);
  assert.equal(core.parseRestart('{"think": "ci"}'), "ci");
  for (const bad of ['{"think": 0}', '{"think": 80}', '{"think": 1.5}', '{"think": "60"}', '{"think": "rm -rf /"}', "[]", "null", "壊れた"]) {
    assert.equal(core.parseRestart(bad), null, bad);
  }
});

// ---- サーバー ----

// 試験で配るページ (Vite の出力の形を真似る)
const TEST_INDEX = '<!doctype html><meta name="live-page-hash" content="__PAGE_HASH__"><script src="/assets/app.js"></script>';

function startServer(
  t: TestContext,
  withControl = false,
  withPage = true,
  allowedOrigin: string | null = null,
): Promise<{ progress: string; control: string; port: number }> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "live-test-"));
  const progress = path.join(directory, "progress.jsonl");
  const control = path.join(directory, "restart-request");
  const distDir = path.join(directory, "dist");
  if (withPage) {
    fs.mkdirSync(path.join(distDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(distDir, "index.html"), TEST_INDEX);
    fs.writeFileSync(path.join(distDir, "assets", "app.js"), "console.log(1);");
    fs.writeFileSync(path.join(distDir, "assets", "voice.wav"), "RIFF");
    fs.writeFileSync(path.join(distDir, ".secret"), "見せない");
    fs.writeFileSync(path.join(directory, "outside.txt"), "dist の外");
  }
  const { server, stop } = createServer(progress, { controlPath: withControl ? control : null, distDir, allowedOrigin });
  t.after(() => {
    stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ progress, control, port: (server.address() as AddressInfo).port }));
  });
}

/** WebSocket の握手をし、届いた文字のフレームを順に渡す。 */
function openSocket(port: number, origin: string, onMessage: (message: Message) => void): net.Socket {
  const socket = net.connect(port, "127.0.0.1");
  let buffer: Buffer = Buffer.alloc(0);
  let head: string | null = null;
  socket.write(
    `GET /ws HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: ${origin}\r\nUpgrade: websocket\r\n` +
      `Connection: Upgrade\r\nSec-WebSocket-Key: ${CLIENT_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  socket.on("data", (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    if (head === null) {
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      head = buffer.subarray(0, end).toString("latin1");
      buffer = buffer.subarray(end + 4);
      onMessage({ head });
    }
    while (buffer.length >= 2) {
      let length = buffer[1];
      let start = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        start = 4;
      }
      if (buffer.length < start + length) return;
      onMessage(JSON.parse(buffer.subarray(start, start + length).toString("utf8")) as Message);
      buffer = buffer.subarray(start + length);
    }
  });
  return socket;
}

test("dist/ のページと部品を返し、ページには版を埋める", async (t: TestContext) => {
  const { port } = await startServer(t);
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  // サーバーが新しくなったら、開いたままのページが読み直すのに使う
  assert.match(html, /<meta name="live-page-hash" content="[0-9a-f]{12}">/);
  const asset = await fetch(`http://127.0.0.1:${port}/assets/app.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type") ?? "", /javascript/);
});

test("声のファイル (.wav) は、音の種類で返す", async (t: TestContext) => {
  const { port } = await startServer(t);

  const voice = await fetch(`http://127.0.0.1:${port}/assets/voice.wav`);

  assert.equal(voice.status, 200);
  assert.equal(voice.headers.get("content-type"), "audio/wav");
});

test("dist/ の外・ドットで始まるファイル・無いファイルは返さない", async (t: TestContext) => {
  const { port } = await startServer(t);
  for (const bad of ["/progress.jsonl", "/..%2Foutside.txt", "/assets/..%2F..%2Foutside.txt", "/.secret", "/%E0%A4%A"]) {
    assert.equal((await fetch(`http://127.0.0.1:${port}${bad}`)).status, 404, bad);
  }
});

test("ページをまだ作っていなければ 503 を返す", async (t: TestContext) => {
  const { port } = await startServer(t, false, false);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 503);
});

test("BogoMIPS を /proc/cpuinfo の中身から取り出す (x86 と Arm の書き方)", () => {
  assert.equal(parseBogomips("processor\t: 0\nbogomips\t: 7372.79\nflags\t: fpu\n"), 7372.79);
  assert.equal(parseBogomips("processor\t: 0\nBogoMIPS\t: 50.00\n"), 50);
  assert.equal(parseBogomips("processor\t: 0\n"), null);
});

test("PC の情報を集め、WebSocket で送る中身にも入れる", () => {
  const host = hostInfo();
  assert.ok(host.name.length > 0);
  assert.ok(host.cores > 0);
  assert.ok(host.memoryBytes > 0);
});

test("ページの版は x.y.z の形", () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
});

test("WebSocket で、いまの様子と、書き足された手が押し出される", async (t: TestContext) => {
  const { progress, port } = await startServer(t);
  fs.writeFileSync(progress, JSON.stringify(PAIRS) + "\n");
  const messages: Message[] = [];
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("押し出しが届かない")), 5000);
    const socket = openSocket(port, `http://localhost:${port}`, (message) => {
      messages.push(message);
      const games = message.games ?? [];
      if (games.length === 2 && games[0].number === 0 && messages.length < 20) {
        fs.appendFileSync(progress, JSON.stringify(move(0, 1, "black", "f5", 4, 1, 9, 100)) + "\n");
      }
      if (games.length === 2 && games[0].number === 1) {
        clearTimeout(timeout);
        socket.destroy();
        resolve();
      }
    });
    t.after(() => socket.destroy());
  });
  const head = messages[0].head ?? "";
  assert.match(head, /101 Switching Protocols/);
  assert.match(String((messages[1] as { pageHash?: string }).pageHash), /^[0-9a-f]{12}$/);
  assert.ok((messages[1] as { host?: { cores: number } }).host?.cores);
  assert.match(head, /s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
  const last = (messages[messages.length - 1].games ?? [])[0];
  assert.deepEqual(last.moves, ["f5"]);
  assert.equal(last.depths.black, 9);
});

test("よそのサイトのページからの WebSocket は断る", async (t: TestContext) => {
  const { port } = await startServer(t);
  const head = await new Promise<string>((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    let text = "";
    socket.write(
      `GET /ws HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: http://evil.example\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${CLIENT_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    socket.on("data", (data: Buffer) => {
      text += data.toString("latin1");
    });
    socket.on("close", () => resolve(text));
  });
  assert.match(head, /403 Forbidden/);
});

/** 打ち直しを頼む。fetch は Host と Origin を書き換えさせないので、http.request で送る。返すのは状態の番号。 */
function restart(port: number, origin: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/restart",
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Host: `localhost:${port}` },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

test("打ち直しの頼みを、頼みのファイルに 1 行書く", async (t: TestContext) => {
  const { control, port } = await startServer(t, true);
  assert.equal(await restart(port, `http://localhost:${port}`, '{"think": 60}'), 202);
  assert.equal(fs.readFileSync(control, "utf8"), "60\n");
});

test("よそのサイトのページからの打ち直しは断る", async (t: TestContext) => {
  const { control, port } = await startServer(t, true);
  assert.equal(await restart(port, "http://evil.example", '{"think": 60}'), 403);
  assert.equal(fs.existsSync(control), false);
});

test("形の違う打ち直しの頼みは断り、ファイルを書かない", async (t: TestContext) => {
  const { control, port } = await startServer(t, true);
  assert.equal(await restart(port, `http://localhost:${port}`, '{"think": "60; rm -rf /"}'), 400);
  assert.equal(fs.existsSync(control), false);
});

test("頼みのファイルを渡さないサーバーは、打ち直しを受け付けない", async (t: TestContext) => {
  const { port } = await startServer(t);
  assert.equal(await restart(port, `http://localhost:${port}`, '{"think": 60}'), 404);
});

/** トンネルごしのつもりで、Host と Origin を付けて WebSocket の握手をし、返事の頭を返す。 */
function handshakeHead(port: number, origin: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    let text = "";
    socket.write(
      `GET /ws HTTP/1.1\r\nHost: some-words.trycloudflare.com\r\nOrigin: ${origin}\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${CLIENT_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    socket.on("data", (data: Buffer) => {
      text += data.toString("latin1");
      if (text.includes("\r\n\r\n")) socket.destroy();
    });
    socket.on("close", () => resolve(text));
  });
}

test("許したオリジンのページからの WebSocket は、Host が違っても受ける (CI のトンネルごし)", async (t: TestContext) => {
  const { port } = await startServer(t, false, true, "https://example.github.io");

  const head = await handshakeHead(port, "https://example.github.io");

  assert.match(head, /101 Switching Protocols/);
});

test("許したオリジンを決めても、ほかのオリジンからの WebSocket は断る", async (t: TestContext) => {
  const { port } = await startServer(t, false, true, "https://example.github.io");

  assert.match(await handshakeHead(port, "https://evil.example"), /403 Forbidden/);
});

test("許したオリジンを決めなければ、Pages のオリジンからの WebSocket も断る", async (t: TestContext) => {
  const { port } = await startServer(t);

  assert.match(await handshakeHead(port, "https://example.github.io"), /403 Forbidden/);
});
