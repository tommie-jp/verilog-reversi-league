// 進み具合のページの、ブラウザの側。league/live_server.mts が WebSocket で押し出す局ごとの様子を、
// 届くたびに描き直す。ブラウザの側から読み直しには行かない。
// 盤は league/replay.js の決まり (ReversiReplay) で、ここまでの手から作る。
// 名前などは textContent で入れ、innerHTML は使わない。
//
// 持ち時間の棒は、手番の側が考え始めてからの時間で、刻々と減らす (requestAnimationFrame)。
// 考える時間はシミュレーションのクロックで数えるので、実時間とは進み方が違う (シミュレーションの 1 秒が、実時間で
// 1.5 秒ほど)。サーバーが手ごとに測った比 (realPerSim) で実時間をシミュレーションの時間に直して減らす。目安の表示。
//
// 優勢ゲージは、格闘ゲームの体力ゲージのように、左から黒・右から白が伸びて真ん中でぶつかる。
// 長さは、いまの石の数の比。CPU は評価値を知らせないので、審判が確かに分かる石の数を使う
// (途中の石の数が多いほど有利とは限らない)。手が進むと、前の長さから新しい長さへ動く (CSS の transition)。
//
// サーバーが打ち直しを受け付けるとき (scripts/battle.sh から立てたとき) は、1 手の持ち時間を選んで
// 「リセットして打ち直す」を押すと、確認のモーダルを出してから、サーバーに打ち直しを頼む。
//
// 音: ゲーム開始・黒の手・白の手・終了で鳴らす。音のファイルは使わず、Web Audio で作る。
// ブラウザは人が操作するまで音を出させないので、「音を出す」のボタンを押してから鳴る (押すと切り替わる)。
// つないだ直後に届く「いまの様子」では鳴らさず、そのあと変わった所 (局が始まった・手が進んだ・終わった) で鳴らす。
(function () {
  "use strict";

  const RETRY_MS = 5000;
  const TICK_MS = 30000; // 「あと N 分」を、手が進まなくても書き直す間隔
  const SIZE = 8;
  const COLUMNS = "abcdefgh";
  const NO_VALUE = "-";
  const WINNERS = { black: "黒の勝ち", white: "白の勝ち", draw: "引き分け" };
  const COLOR_LABELS = { black: "● 黒", white: "○ 白" };
  const CROWN = "👑";
  // 持ち時間の棒の色を変える、残りの割合
  const LOW_RATIO = 0.3;
  const CRITICAL_RATIO = 0.1;

  const grid = document.querySelector(".live-grid");
  const summary = document.getElementById("live-summary");
  const status = document.getElementById("live-status");
  const control = document.getElementById("live-control");
  const thinkInput = document.getElementById("live-think");
  const thinkCi = document.getElementById("live-think-ci");
  const controlStatus = document.getElementById("live-control-status");
  const dialog = document.getElementById("live-dialog");
  const dialogText = document.getElementById("live-dialog-text");
  const soundButton = document.getElementById("live-sound");
  const pageVersion = document.querySelector('meta[name="live-version"]')?.content ?? "";
  // 持ち時間の欄を、人が触る前だけ、いまの設定で埋める
  let controlTouched = false;
  let pendingThink = null;
  const rules = globalThis.ReversiReplay;
  let games = [];
  let settings = { thinkSeconds: null, limitSeconds: null };
  // 刻々と書き直す持ち時間の棒。{ fill, text, game } の並び
  let clocks = [];
  // 局ごとの、前に描いた優勢ゲージの黒の割合 (0〜1)。新しい割合へ動かすのに使う
  const previousShares = new Map();

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function stateLabel(game) {
    if (game.state === "waiting") return "待ち";
    if (game.state === "playing") return "対局中";
    const winner = WINNERS[game.winner] ?? String(game.winner);
    return game.reason === "normal" ? `終わり (${winner})` : `終わり (${winner}・${game.reason})`;
  }

  function endLabel(end) {
    if (end === null || end === undefined) return NO_VALUE;
    const minutes = Math.max(0, Math.round((end * 1000 - Date.now()) / 60000));
    const time = new Date(end * 1000).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
    return `${time} (あと ${minutes} 分)`;
  }

  function secondsLabel(seconds) {
    return `${Number(seconds.toFixed(1))} 秒`;
  }

  function thinkTimeLabel() {
    const { thinkSeconds, limitSeconds } = settings;
    if (thinkSeconds === null && limitSeconds === null) return null;
    const think = thinkSeconds === null ? "CPU の設定のまま" : secondsLabel(thinkSeconds);
    return limitSeconds === null ? think : `${think} (${secondsLabel(limitSeconds)}を超えると時間切れ)`;
  }

  /** 棒の長さの基準の秒数。CPU の持ち時間が分かればそれ、分からなければ時間切れまでの秒数。 */
  function clockSeconds() {
    return settings.thinkSeconds ?? settings.limitSeconds;
  }

  /** 手番の側が考え始めてから使ったシミュレーションの時間 (秒) の目安。 */
  function usedSeconds(game, nowMs) {
    const real = Math.max(0, nowMs / 1000 - game.turnStartedAt);
    return game.realPerSim ? real / game.realPerSim : real;
  }

  function clockNode(game) {
    const total = clockSeconds();
    if (game.state !== "playing" || !game.toMove || game.turnStartedAt === null || total === null) return null;
    const box = element("div", "live-clock");
    const head = element("p", "live-clock-head");
    head.append(element("span", "", `持ち時間 ${COLOR_LABELS[game.toMove] ?? ""}の番`));
    const text = element("span", "live-clock-text");
    head.append(text);
    const bar = element("div", "live-clock-bar");
    bar.setAttribute("role", "meter");
    bar.setAttribute("aria-label", "手番の側の持ち時間の残り");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(total));
    const fill = element("div", "live-clock-fill");
    bar.append(fill);
    box.append(head, bar);
    clocks.push({ fill, text, bar, game, total });
    return box;
  }

  function tickClocks() {
    const nowMs = Date.now();
    for (const clock of clocks) {
      const left = Math.max(0, clock.total - usedSeconds(clock.game, nowMs));
      const ratio = left / clock.total;
      clock.fill.style.width = `${(ratio * 100).toFixed(2)}%`;
      clock.fill.classList.toggle("is-low", ratio <= LOW_RATIO && ratio > CRITICAL_RATIO);
      clock.fill.classList.toggle("is-critical", ratio <= CRITICAL_RATIO);
      clock.text.textContent = `残り ${left.toFixed(1)} 秒 / ${secondsLabel(clock.total)}`;
      clock.bar.setAttribute("aria-valuenow", left.toFixed(0));
    }
    requestAnimationFrame(tickClocks);
  }

  function blackShare(game) {
    const total = game.blackDiscs + game.whiteDiscs;
    return total > 0 ? game.blackDiscs / total : 0.5;
  }

  function gaugeNode(game, key) {
    const share = blackShare(game);
    const gauge = element("div", "live-gauge");
    gauge.setAttribute("role", "img");
    gauge.setAttribute("aria-label", `優勢ゲージ (いまの石の数): 黒 ${game.blackDiscs}、白 ${game.whiteDiscs}`);
    const head = element("div", "live-gauge-head");
    head.append(
      element("span", "live-gauge-count is-black", `● ${game.blackDiscs}`),
      element("span", "live-gauge-vs", "VS"),
      element("span", "live-gauge-count is-white", `${game.whiteDiscs} ○`),
    );
    const bar = element("div", "live-gauge-bar");
    const black = element("div", "live-gauge-black");
    const white = element("div", "live-gauge-white");
    bar.append(black, white, element("div", "live-gauge-center"));
    gauge.append(head, bar);
    if (share > 0.5) gauge.classList.add("is-black-ahead");
    if (share < 0.5) gauge.classList.add("is-white-ahead");
    // 前の割合で描いてから、次のフレームで新しい割合にすると、CSS の transition で動く
    const before = previousShares.get(key) ?? 0.5;
    const place = (value) => {
      black.style.width = `${(value * 100).toFixed(2)}%`;
      white.style.width = `${((1 - value) * 100).toFixed(2)}%`;
    };
    place(before);
    requestAnimationFrame(() => requestAnimationFrame(() => place(share)));
    previousShares.set(key, share);
    return gauge;
  }

  function depthLabel(depth) {
    return depth === null || depth === undefined ? NO_VALUE : `${depth} 手`;
  }

  function boardNode(game) {
    const states = rules.replay(game.moves.filter((move) => /^(?:[a-h][1-8]|pass)$/.test(move)));
    const state = states[states.length - 1];
    let last = -1;
    for (const item of states) if (item.last >= 0) last = item.last;
    const board = element("div", "rv-board");
    board.setAttribute("role", "img");
    board.setAttribute("aria-label", `黒 ${game.blackDiscs}、白 ${game.whiteDiscs}`);
    board.appendChild(element("span", "rv-label"));
    for (const letter of COLUMNS) board.appendChild(element("span", "rv-label", letter));
    for (let row = 0; row < SIZE; row++) {
      board.appendChild(element("span", "rv-label", String(row + 1)));
      for (let column = 0; column < SIZE; column++) {
        const index = row * SIZE + column;
        const classes = ["rv-cell"];
        if (state.board[index] === rules.BLACK) classes.push("is-black");
        else if (state.board[index] === rules.WHITE) classes.push("is-white");
        if (index === last) classes.push("is-last");
        const cell = element("span", classes.join(" "));
        cell.appendChild(element("span", "rv-disc"));
        board.appendChild(cell);
      }
    }
    return board;
  }

  function cardNode(game, number) {
    const card = element("section", `live-card is-${game.state}`);
    card.appendChild(element("h3", "", `${number} 局目`));
    const players = element("p", "live-players");
    // 終わった局では、勝った側の名前に冠を付ける (引き分けには付けない)
    const crown = (color) => (game.state === "finished" && game.winner === color ? `${CROWN} ` : "");
    players.append(
      `● ${crown("black")}${game.black}`,
      document.createElement("br"),
      `○ ${crown("white")}${game.white}`,
    );
    card.appendChild(players);
    card.appendChild(gaugeNode(game, `${number}:${game.black}:${game.white}`));
    card.appendChild(boardNode(game));
    const clock = clockNode(game);
    if (clock) card.appendChild(clock);
    const facts = element("dl");
    const rows = [
      ["状態", stateLabel(game)],
      ["手数", String(game.number)],
      ["石 (黒-白)", `${game.blackDiscs}-${game.whiteDiscs}`],
      ["直前の手", game.moves.length > 0 ? game.moves[game.moves.length - 1] : NO_VALUE],
      ["読み (黒・白)", `${depthLabel(game.depths.black)}・${depthLabel(game.depths.white)}`],
      ["推定終了時刻", endLabel(game.estimatedEnd)],
    ];
    for (const [name, value] of rows) facts.append(element("dt", "", name), element("dd", "", value));
    card.appendChild(facts);
    return card;
  }

  function summaryText() {
    if (games.length === 0) return "対局はまだ始まっていない";
    const count = (state) => games.filter((game) => game.state === state).length;
    let text = `${games.length} 局のうち、終わり ${count("finished")}・対局中 ${count("playing")}・待ち ${count("waiting")}`;
    const think = thinkTimeLabel();
    if (think !== null) text += `。1 手の持ち時間: ${think}`;
    const playing = games.filter((game) => game.state === "playing");
    const known = playing.every((game) => game.estimatedEnd !== null);
    if (playing.length > 0 && known && count("waiting") === 0) {
      text += `。全局の推定終了時刻: ${endLabel(Math.max(...playing.map((game) => game.estimatedEnd)))}`;
    }
    return text;
  }

  function render() {
    clocks = [];
    summary.textContent = summaryText();
    grid.replaceChildren(...games.map((game, index) => cardNode(game, index + 1)));
  }

  // ---- 音 ----

  const SOUND_KEY = "live-sound-on";
  const SOUND_VOLUME = 0.18;
  // 黒の手は低く、白の手は高く鳴らす (Hz)
  const STONE_HZ = { black: 330, white: 660 };
  const START_NOTES = [523.25, 659.25, 783.99]; // ド・ミ・ソ
  const END_NOTES = [523.25, 659.25, 783.99, 1046.5]; // ド・ミ・ソ・高いド
  let audio = null;
  let soundOn = false;
  // 局ごとの、前に見た様子 (鳴らすかどうかを決めるのに使う)。null なら、まだ 1 度も見ていない
  let heard = null;

  function readSoundSetting() {
    try {
      return localStorage.getItem(SOUND_KEY) === "1";
    } catch {
      return false;
    }
  }

  function saveSoundSetting(on) {
    try {
      localStorage.setItem(SOUND_KEY, on ? "1" : "0");
    } catch {
      // 保存できなくても、このページの間は切り替わる
    }
  }

  function showSoundButton() {
    soundButton.textContent = soundOn ? "🔊 音を消す" : "🔇 音を出す";
    soundButton.setAttribute("aria-pressed", String(soundOn));
  }

  /** 1 つの音を、start 秒あとから duration 秒鳴らす。 */
  function tone(frequency, start, duration, type, volume) {
    const now = audio.currentTime + start;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.02);
  }

  function play(kind, color) {
    if (!soundOn || audio === null || audio.state !== "running") return;
    if (kind === "stone") {
      tone(STONE_HZ[color] ?? STONE_HZ.black, 0, 0.09, "triangle", SOUND_VOLUME);
    } else if (kind === "start") {
      START_NOTES.forEach((note, i) => tone(note, i * 0.09, 0.16, "square", SOUND_VOLUME * 0.5));
    } else if (kind === "end") {
      END_NOTES.forEach((note, i) => tone(note, i * 0.12, i === END_NOTES.length - 1 ? 0.6 : 0.18, "square", SOUND_VOLUME * 0.5));
    }
  }

  /** 前に見た様子と比べて、変わった所の音を鳴らす。手が同時にいくつ進んでも、1 局 1 つだけ鳴らす。 */
  function soundChanges(next) {
    const before = heard;
    heard = new Map(next.map((game, i) => [i, { state: game.state, number: game.number, key: `${game.black}|${game.white}` }]));
    if (before === null) return;
    next.forEach((game, i) => {
      const old = before.get(i);
      const same = old !== undefined && old.key === `${game.black}|${game.white}`;
      if (game.state === "finished" && (!same || old.state !== "finished")) {
        play("end");
      } else if (game.state === "playing" && (!same || old.state === "waiting" || game.number < old.number)) {
        play("start");
      } else if (same && game.state === "playing" && game.number > old.number) {
        // 手を打った側は、いまの手番の逆
        play("stone", game.toMove === "black" ? "white" : "black");
      }
    });
  }

  soundButton.addEventListener("click", async () => {
    soundOn = !soundOn;
    saveSoundSetting(soundOn);
    if (soundOn) {
      try {
        audio = audio ?? new AudioContext();
        await audio.resume();
        play("stone", "black");
      } catch {
        soundOn = false;
        soundButton.title = "このブラウザでは音を出せません";
      }
    }
    showSoundButton();
  });

  // 前に音を出していたら、ボタンを「音を消す」にしておく。ブラウザは操作までは鳴らさないので、
  // 最初にページのどこかを押したときに音を出せる状態にする
  soundOn = readSoundSetting();
  showSoundButton();
  document.addEventListener(
    "pointerdown",
    () => {
      if (soundOn && audio === null) {
        try {
          audio = new AudioContext();
          void audio.resume();
        } catch {
          soundOn = false;
          showSoundButton();
        }
      }
    },
    { once: true },
  );

  // ---- 持ち時間の設定と打ち直し ----

  function showControl(message) {
    if (!message.canRestart) return;
    control.hidden = false;
    thinkInput.max = String(message.maxThinkSeconds);
    if (controlTouched) return;
    if (settings.thinkSeconds !== null) {
      thinkInput.value = String(Math.round(settings.thinkSeconds));
      thinkCi.checked = false;
    } else if (settings.limitSeconds !== null) {
      thinkCi.checked = true;
    }
    thinkInput.disabled = thinkCi.checked;
  }

  function chosenThink() {
    if (thinkCi.checked) return "ci";
    const value = Number(thinkInput.value);
    const max = Number(thinkInput.max);
    return Number.isInteger(value) && value >= 1 && value <= max ? value : null;
  }

  function thinkText(think) {
    return think === "ci" ? "CPU の設定のまま (CI と同じ)" : `1 手 ${think} 秒`;
  }

  async function requestRestart(think) {
    controlStatus.textContent = "打ち直しを頼んでいる…";
    try {
      const response = await fetch("/api/restart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ think }),
      });
      const body = await response.json();
      controlStatus.textContent = body.ok
        ? `${thinkText(think)}で打ち直す。CPU を作り直してから始まる (数十秒かかる)`
        : `打ち直せなかった: ${body.error}`;
    } catch (error) {
      controlStatus.textContent = `打ち直せなかった (サーバーにつながらない): ${error}`;
    }
  }

  thinkInput.addEventListener("input", () => {
    controlTouched = true;
  });
  thinkCi.addEventListener("change", () => {
    controlTouched = true;
    thinkInput.disabled = thinkCi.checked;
  });
  control.addEventListener("submit", (event) => {
    event.preventDefault();
    const think = chosenThink();
    if (think === null) {
      controlStatus.textContent = `持ち時間は 1〜${thinkInput.max} 秒にしてください`;
      return;
    }
    pendingThink = think;
    dialogText.textContent = `${thinkText(think)}で、すべての局を最初から打ち直します。`;
    dialog.showModal();
  });
  dialog.addEventListener("close", () => {
    if (dialog.returnValue === "confirm" && pendingThink !== null) requestRestart(pendingThink);
    pendingThink = null;
  });

  function connect() {
    const socket = new WebSocket(`ws://${location.host}/ws`);
    socket.onopen = function () {
      status.textContent = "つながっている。手が進むたびに書き換わる";
    };
    socket.onmessage = function (event) {
      const message = JSON.parse(event.data);
      // サーバーが新しくなっていたら (版が違えば)、ページを読み直して新しい HTML と JavaScript にする
      if (message.version && pageVersion && message.version !== pageVersion) {
        location.reload();
        return;
      }
      games = message.games;
      settings = message.settings ?? settings;
      soundChanges(games);
      render();
      showControl(message);
    };
    socket.onclose = function () {
      status.textContent = "つながっていない (対局が終わったか、scripts/battle.sh が止まった)。5 秒ごとにつなぎ直す";
      setTimeout(connect, RETRY_MS);
    };
  }

  setInterval(render, TICK_MS);
  requestAnimationFrame(tickClocks);
  connect();
})();
