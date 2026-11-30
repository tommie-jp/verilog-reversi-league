// 進み具合のページの、ブラウザの側。league/live_server.mts が WebSocket で押し出す局ごとの様子を、
// 届くたびに描き直す。ブラウザの側から読み直しには行かない。
// 盤は league/replay.js の決まり (ReversiReplay) で、ここまでの手から作る。
// 名前などは textContent で入れ、innerHTML は使わない。
(function () {
  "use strict";

  const RETRY_MS = 5000;
  const TICK_MS = 30000; // 「あと N 分」を、手が進まなくても書き直す間隔
  const SIZE = 8;
  const COLUMNS = "abcdefgh";
  const NO_VALUE = "-";
  const WINNERS = { black: "黒の勝ち", white: "白の勝ち", draw: "引き分け" };

  const grid = document.querySelector(".live-grid");
  const summary = document.getElementById("live-summary");
  const status = document.getElementById("live-status");
  const rules = globalThis.ReversiReplay;
  let games = [];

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
    players.append(`● ${game.black}`, document.createElement("br"), `○ ${game.white}`);
    card.appendChild(players);
    card.appendChild(boardNode(game));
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
    const playing = games.filter((game) => game.state === "playing");
    const known = playing.every((game) => game.estimatedEnd !== null);
    if (playing.length > 0 && known && count("waiting") === 0) {
      text += `。全部が終わる見込み: ${endLabel(Math.max(...playing.map((game) => game.estimatedEnd)))}`;
    }
    return text;
  }

  function render() {
    summary.textContent = summaryText();
    grid.replaceChildren(...games.map((game, index) => cardNode(game, index + 1)));
  }

  function connect() {
    const socket = new WebSocket(`ws://${location.host}/ws`);
    socket.onopen = function () {
      status.textContent = "つながっている。手が進むたびに書き換わる";
    };
    socket.onmessage = function (event) {
      games = JSON.parse(event.data).games;
      render();
    };
    socket.onclose = function () {
      status.textContent = "つながっていない (対局が終わったか、scripts/battle.sh が止まった)。5 秒ごとにつなぎ直す";
      setTimeout(connect, RETRY_MS);
    };
  }

  setInterval(render, TICK_MS);
  connect();
})();
