// ライブのページの対戦表を描く。組み立ては shared/liveMatrix.ts。
// トンネルの先から届いた名前を出すので、文字としてだけ描く (innerHTML を使わない)。
import { buildMatrix, mood, type LiveDiscs, type MatrixCell } from "../shared/liveMatrix.ts";
import type { Game } from "../shared/progress.ts";

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== "") node.className = className;
  node.append(...children);
  return node;
}

function label(tag: "th" | "td", number: number, name: string): HTMLElement {
  const span = element("span", "", `#${number}`);
  span.title = name;
  return element(tag, "", span);
}

// 石の数を 2 桁にそろえる空白 (数字と同じ幅の U+2007)。札の幅が手ごとに変わらず、縦にも並ぶ
const FIGURE_SPACE = "\u2007";

function count(value: number): string {
  return String(value).padStart(2, FIGURE_SPACE);
}

function discs(live: LiveDiscs): HTMLElement {
  const chip = element("span", "live-discs", `●${count(live.black)}-○${count(live.white)}`);
  chip.title = `対局中: 黒 ${live.black}・白 ${live.white} (行の CPU は${live.isRowBlack ? "黒" : "白"})`;
  return chip;
}

function cell(value: MatrixCell | null, isSame: boolean): HTMLElement {
  if (isSame) return element("td", "", element("span", "muted", "—"));
  const td = element("td", "");
  if (value === null) return td;
  if (value.finished > 0) td.append(element("span", mood(value), `${value.wins}-${value.losses}-${value.draws}`));
  td.append(...value.live.map(discs));
  return td;
}

// 最後に描いた対戦表の中身 (root ごと)。同じなら描き直さない (再生のページは、手が進まなくても描き直しを呼ぶ)
const drawn = new WeakMap<HTMLElement, string>();
// 横にスクロールした位置 (root ごと)。スクロールのたびに覚え、作り直した表に当てる。
// 表がいったん空になっても (再生のやり直しなど) 忘れない
const scrolled = new WeakMap<HTMLElement, number>();

/** 対戦表を root に描き直す。局が無ければ空にする。横にスクロールした位置は、描き直しても保つ。 */
export function renderMatrix(root: HTMLElement, games: readonly Game[]): void {
  if (games.length === 0) {
    drawn.delete(root);
    root.replaceChildren();
    return;
  }
  const matrix = buildMatrix(games);
  const key = JSON.stringify(matrix);
  if (drawn.get(root) === key) return;
  drawn.set(root, key);
  const { players, rows: rowNames, cells } = matrix;
  const legend = element(
    "ul",
    "matrix-legend",
    ...players.map((name, i) => element("li", "", element("span", "legend-number", `#${i + 1}`), ` ${name}`)),
  );
  const head = element("tr", "", element("th", ""), ...players.map((name, i) => label("th", i + 1, name)));
  const rows = rowNames.map((name, i) =>
    element("tr", "", label("td", i + 1, name), ...cells[i].map((value, j) => cell(value, i === j))),
  );
  const table = element("table", "matrix", element("thead", "", head), element("tbody", "", ...rows));
  const scroller = element("div", "scroll", table);
  root.replaceChildren(
    element("h3", "", "対戦表"),
    element(
      "p",
      "note",
      "行の CPU から見た「勝-敗-分」。黄色は対局中の局の石の数 (●黒-○白) で、手が進むたびに書き換わる。",
    ),
    legend,
    scroller,
  );
  scroller.scrollLeft = scrolled.get(root) ?? 0;
  // 表が狭いと、ブラウザが位置を端に詰める。詰めた値は覚えず、人がスクロールしてから覚える
  const restoredTo = scroller.scrollLeft;
  let hasMoved = false;
  scroller.addEventListener(
    "scroll",
    () => {
      if (!hasMoved && scroller.scrollLeft === restoredTo) return;
      hasMoved = true;
      scrolled.set(root, scroller.scrollLeft);
    },
    { passive: true },
  );
}
