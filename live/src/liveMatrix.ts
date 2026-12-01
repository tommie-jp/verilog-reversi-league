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

/** 対戦表を root に描き直す。局が無ければ空にする。 */
export function renderMatrix(root: HTMLElement, games: readonly Game[]): void {
  if (games.length === 0) {
    root.replaceChildren();
    return;
  }
  const { players, rows: rowNames, cells } = buildMatrix(games);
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
  root.replaceChildren(
    element("h3", "", "対戦表"),
    element(
      "p",
      "note",
      "行の CPU から見た「勝-敗-分」。黄色は対局中の局の石の数 (●黒-○白) で、手が進むたびに書き換わる。",
    ),
    legend,
    element("div", "scroll", table),
  );
}
