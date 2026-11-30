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
      ["終わる見込み", endLabel(game.estimatedEnd)],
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
      text += `。全部が終わる見込み: ${endLabel(Math.max(...playing.map((game) => game.estimatedEnd)))}`;
    }
    return text;
  }

  function render() {
    clocks = [];
    summary.textContent = summaryText();
    grid.replaceChildren(...games.map((game, index) => cardNode(game, index + 1)));
  }

  function connect() {
    const socket = new WebSocket(`ws://${location.host}/ws`);
    socket.onopen = function () {
      status.textContent = "つながっている。手が進むたびに書き換わる";
    };
    socket.onmessage = function (event) {
      const message = JSON.parse(event.data);
      games = message.games;
      settings = message.settings ?? settings;
      render();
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
