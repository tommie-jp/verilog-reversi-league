// 棋譜の再生。対局の一覧の「棋譜」を開くと、その局の盤を 1 手ずつ動かして見られるようにする。
//
// 棋譜は <div class="replay" data-moves="f5 d6 pass ..."> から読む。手は a1〜h8 か pass だけを受け付け、
// 形の違うものが 1 つでもあれば再生しない。盤や文字は DOM の API (textContent) で作り、innerHTML は使わない。
// JavaScript が動かなくても、手の一覧と続け書きの棋譜はそのまま見られる。
// 盤の決まりの部分は Node でも読めるようにしてあり、tests/js/ で試験する。
(function (root) {
  "use strict";

  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const SIZE = 8;
  const DIRECTIONS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  const MOVE_PATTERN = /^(?:[a-h][1-8]|pass)$/;
  const MAX_MOVES = 128;
  const PLAY_INTERVAL_MS = 700;
  const COLUMNS = "abcdefgh";
  const PLAY_LABEL = "▶";
  const PAUSE_LABEL = "❚❚";

  // ---- 盤の決まり ----

  function initialBoard() {
    const board = new Array(SIZE * SIZE).fill(EMPTY);
    board[3 * SIZE + 3] = WHITE; // d4
    board[4 * SIZE + 4] = WHITE; // e5
    board[3 * SIZE + 4] = BLACK; // e4
    board[4 * SIZE + 3] = BLACK; // d5
    return board;
  }

  function squareIndex(move) {
    return (move.charCodeAt(1) - 49) * SIZE + (move.charCodeAt(0) - 97);
  }

  function squareName(index) {
    return COLUMNS[index % SIZE] + String(Math.floor(index / SIZE) + 1);
  }

  /** color が index に打ったときに返る石の番号の並び。打てなければ空。 */
  function flipsFor(board, index, color) {
    if (board[index] !== EMPTY) return [];
    const opponent = color === BLACK ? WHITE : BLACK;
    const row = Math.floor(index / SIZE);
    const col = index % SIZE;
    let flipped = [];
    for (const [dr, dc] of DIRECTIONS) {
      const line = [];
      let r = row + dr;
      let c = col + dc;
      while (r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === opponent) {
        line.push(r * SIZE + c);
        r += dr;
        c += dc;
      }
      if (line.length > 0 && r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === color) {
        flipped = flipped.concat(line);
      }
    }
    return flipped.sort((a, b) => a - b);
  }

  /** 空白で区切った棋譜を手の並びにする。形の違う手があれば null。 */
  function parseMoves(text) {
    const moves = String(text).trim().split(/\s+/).filter((move) => move !== "");
    if (moves.length > MAX_MOVES || !moves.every((move) => MOVE_PATTERN.test(move))) return null;
    return moves;
  }

  /**
   * 初期局面から打ち直した局面の並び。states[n] は n 手目のあと (states[0] は初期局面)。
   * 合法でない手があれば、そこまでで止める (審判が確かめた棋譜なので、ふつうは起きない)。
   */
  function replay(moves) {
    let board = initialBoard();
    let color = BLACK;
    const states = [{ board, last: -1, flipped: [], mover: EMPTY, pass: false, move: "" }];
    for (const move of moves) {
      if (move === "pass") {
        states.push({ board, last: -1, flipped: [], mover: color, pass: true, move });
      } else {
        const index = squareIndex(move);
        const flipped = flipsFor(board, index, color);
        if (flipped.length === 0) break;
        board = board.slice();
        board[index] = color;
        for (const i of flipped) board[i] = color;
        states.push({ board, last: index, flipped, mover: color, pass: false, move });
      }
      color = color === BLACK ? WHITE : BLACK;
    }
    return states;
  }

  function count(board) {
    return {
      black: board.filter((cell) => cell === BLACK).length,
      white: board.filter((cell) => cell === WHITE).length,
    };
  }

  // ---- 表示 ----

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, title, onClick) {
    const node = element("button", "rv-button", label);
    node.type = "button";
    node.title = title;
    node.setAttribute("aria-label", title);
    node.addEventListener("click", onClick);
    return node;
  }

  function buildBoard() {
    const grid = element("div", "rv-board");
    grid.setAttribute("role", "img");
    const corner = element("span", "rv-label");
    grid.appendChild(corner);
    for (const letter of COLUMNS) grid.appendChild(element("span", "rv-label", letter));
    const cells = [];
    for (let row = 0; row < SIZE; row++) {
      grid.appendChild(element("span", "rv-label", String(row + 1)));
      for (let col = 0; col < SIZE; col++) {
        const cell = element("span", "rv-cell");
        cell.appendChild(element("span", "rv-disc"));
        cells.push(cell);
        grid.appendChild(cell);
      }
    }
    return { grid, cells };
  }

  function describe(state, ply, total) {
    if (ply === 0) return `初期局面 (全 ${total} 手)`;
    const who = state.mover === BLACK ? "●黒" : "○白";
    const what = state.pass ? "パス" : `${state.move} (${state.flipped.length} 枚返し)`;
    return `${ply} / ${total} 手目: ${who} ${what}`;
  }

  function mount(container) {
    const moves = parseMoves(container.getAttribute("data-moves") || "");
    if (moves === null) return;
    const states = replay(moves);
    const total = states.length - 1;
    let ply = 0;
    let timer = null;

    const { grid, cells } = buildBoard();
    const status = element("p", "rv-status");
    status.setAttribute("aria-live", "polite");
    const score = element("p", "rv-score");
    const slider = element("input", "rv-slider");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(total);
    slider.value = "0";
    slider.setAttribute("aria-label", "手数");
    const playButton = button(PLAY_LABEL, "再生", () => (timer ? stop() : play()));
    const controls = element("div", "rv-controls");
    controls.append(
      button("⇤", "最初", () => go(0)),
      button("‹", "1 手戻る", () => go(ply - 1)),
      playButton,
      button("›", "1 手進む", () => go(ply + 1)),
      button("⇥", "最後", () => go(total)),
    );
    container.append(grid, controls, slider, status, score);
    const items = container.closest(".kifu")?.querySelectorAll("li[data-ply]") ?? [];

    function render() {
      const state = states[ply];
      const flipped = new Set(state.flipped);
      cells.forEach((cell, index) => {
        const value = state.board[index];
        cell.classList.toggle("is-black", value === BLACK);
        cell.classList.toggle("is-white", value === WHITE);
        cell.classList.toggle("is-last", index === state.last);
        cell.classList.toggle("is-flipped", flipped.has(index));
      });
      const { black, white } = count(state.board);
      grid.setAttribute("aria-label", `${describe(state, ply, total)}。黒 ${black}、白 ${white}`);
      status.textContent = describe(state, ply, total);
      score.textContent = `● ${black}  ○ ${white}`;
      slider.value = String(ply);
      items.forEach((item) => item.classList.toggle("is-current", Number(item.dataset.ply) === ply));
    }

    function go(next) {
      ply = Math.max(0, Math.min(total, next));
      if (ply === total) stop();
      render();
    }

    function play() {
      if (ply === total) ply = 0;
      playButton.textContent = PAUSE_LABEL;
      playButton.title = "停止";
      playButton.setAttribute("aria-label", "停止");
      timer = setInterval(() => go(ply + 1), PLAY_INTERVAL_MS);
      render();
    }

    function stop() {
      if (timer) clearInterval(timer);
      timer = null;
      playButton.textContent = PLAY_LABEL;
      playButton.title = "再生";
      playButton.setAttribute("aria-label", "再生");
    }

    slider.addEventListener("input", () => {
      stop();
      go(Number(slider.value));
    });
    container.tabIndex = 0;
    container.addEventListener("keydown", (event) => {
      const keys = { ArrowLeft: ply - 1, ArrowRight: ply + 1, Home: 0, End: total };
      if (event.key in keys) {
        event.preventDefault();
        stop();
        go(keys[event.key]);
      }
    });
    items.forEach((item) =>
      item.addEventListener("click", () => {
        stop();
        go(Number(item.dataset.ply));
      }),
    );
    const details = container.closest("details");
    details?.addEventListener("toggle", () => {
      if (!details.open) stop();
    });
    render();
  }

  /** 棋譜を開いたときに、初めてその局の盤を作る (局が多いページでも軽くするため)。 */
  function start() {
    document.querySelectorAll("details.kifu").forEach((details) => {
      const container = details.querySelector(".replay");
      if (!container) return;
      const mountOnce = () => {
        if (details.open && !container.dataset.mounted) {
          container.dataset.mounted = "1";
          mount(container);
        }
      };
      details.addEventListener("toggle", mountOnce);
      mountOnce();
    });
  }

  // ---- 対戦表から棋譜へ飛ぶ ----
  // 対戦表の「勝-敗-分」は #kifu-<局の番号> へのリンク。飛んだ先の局と、同じ組 (data-pair が同じ) のもう 1 局の
  // 棋譜を開き、その局の行に印を付けて、行が見えるところまで送る。

  const KIFU_HASH = /^#kifu-[0-9]+$/;
  const PAIR_PATTERN = /^[0-9]+$/;
  const TARGET_CLASS = "is-target";

  /** 棋譜の <details> がある行 (tr.extra) と、その上の局の行。 */
  function rowsOf(details) {
    const extra = details.closest("tr");
    const game = extra ? extra.previousElementSibling : null;
    return [game, extra].filter((row) => row !== null);
  }

  function openFromHash() {
    if (!KIFU_HASH.test(location.hash)) return;
    const target = document.getElementById(location.hash.slice(1));
    if (!target || !target.matches("details.kifu")) return;
    const pair = target.dataset.pair;
    const group = pair && PAIR_PATTERN.test(pair)
      ? Array.from(document.querySelectorAll(`details.kifu[data-pair="${pair}"]`))
      : [target];
    document.querySelectorAll(`tr.${TARGET_CLASS}`).forEach((row) => row.classList.remove(TARGET_CLASS));
    for (const details of group) {
      details.open = true; // toggle で盤を作る (start の mountOnce)
      rowsOf(details).forEach((row) => row.classList.add(TARGET_CLASS));
    }
    (rowsOf(target)[0] || target).scrollIntoView({ block: "start" });
  }

  function startJumps() {
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    // 同じリンクをもう一度押しても hashchange は起きないので、押したときにも開く
    document.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest('a[href^="#kifu-"]') : null;
      if (link) setTimeout(openFromHash, 0);
    });
  }

  const api = { EMPTY, BLACK, WHITE, initialBoard, parseMoves, replay, count, flipsFor, squareName };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.ReversiReplay = api;
    const ready = () => {
      start();
      startJumps();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
    else ready();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
