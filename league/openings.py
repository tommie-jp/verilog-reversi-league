"""開始局面 (序盤の手の並び)。手元で CPU の強さを比べるときに、局ごとに違う局面から打たせるのに使う。

CPU は同じ局面では毎回同じ手を打つので、初期局面からだけ打たせると、同じ相手とは同じ 1 局にしかならない。
序盤の数手を審判が決め、その局面を RUP の BO の行で CPU に渡してから打たせると、局の数を増やせる。
リーグの対戦 (CI) では使わない。

開始局面のファイルは 1 行に 1 つ。初期局面からの手を続けて書く (例: f5d6c3d3)。# から後ろと空の行は読み飛ばす。
手の数は偶数にする (SB を受けた黒が最初に打つので、開始局面は黒の番でなければならない)。パスは書けない。

使い方:
    python3 -m league.openings --plies 4 > openings.txt
初期局面から --plies 手で行ける局面を、1 つの局面につき 1 行ずつ出す。盤を回したり裏返したりして重なる局面は 1 つにまとめる。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from league.board import BLACK, Board, bits_to_indices, other, parse_square, square_name

SQUARE_CHARS = 2
BOARD_SQUARES = 64
BOARD_SIDE = 8
DEFAULT_PLIES = 4
MAX_PLIES = 8  # 局面の数は手数とともに急に増える (8 手で 5 万ほど)
COMMENT_MARK = "#"
BOARD_PREFIX = "BO"
EMPTY_CHAR, BLACK_CHAR, WHITE_CHAR = "0", "1", "2"


class OpeningError(ValueError):
    """開始局面の書き方の誤り。"""


def parse_opening(text: str) -> list[str]:
    """f5d6c3d3 のような手の並びを、マスの名前の並びにする。形が違えば OpeningError。"""
    if len(text) % SQUARE_CHARS != 0:
        raise OpeningError(f"手の並びの長さが半端です: {text!r}")
    moves = [text[i : i + SQUARE_CHARS] for i in range(0, len(text), SQUARE_CHARS)]
    for move in moves:
        if parse_square(move) is None:
            raise OpeningError(f"マスの名前ではありません: {move!r} ({text!r})")
    return moves


def opening_board(moves: list[str]) -> Board:
    """初期局面から moves を打った局面を返す。合法でない手があるか、黒の番で終わらなければ OpeningError。"""
    board, color = Board.initial(), BLACK
    for move in moves:
        index = parse_square(move)
        if index is None or not board.is_legal(color, index):
            raise OpeningError(f"{''.join(moves)} の {move} は合法手ではありません")
        board, color = board.play(color, index), other(color)
    if color != BLACK:
        raise OpeningError(f"{''.join(moves)} は手の数が奇数です (開始局面は黒の番にします)")
    if not board.moves(BLACK):
        raise OpeningError(f"{''.join(moves)} のあと、黒に打てる手がありません")
    return board


def load_openings(path: Path) -> list[list[str]]:
    """開始局面のファイルを読み、確かめてから手の並びの並びを返す。"""
    openings = []
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        text = raw.split(COMMENT_MARK, 1)[0].strip()
        if not text:
            continue
        try:
            moves = parse_opening(text)
            opening_board(moves)
        except OpeningError as error:
            raise OpeningError(f"{path} の {number} 行目: {error}") from error
        openings.append(moves)
    if not openings:
        raise OpeningError(f"{path} に開始局面が 1 つもありません")
    return openings


def board_line(board: Board) -> str:
    """局面を RUP の BO の行にする (§8: a1, b1, ... h8 の順に 64 文字。空き 0・黒 1・白 2)。"""
    squares = (
        BLACK_CHAR if board.black >> i & 1 else WHITE_CHAR if board.white >> i & 1 else EMPTY_CHAR
        for i in range(BOARD_SQUARES)
    )
    return BOARD_PREFIX + "".join(squares)


def parse_board_line(line: str) -> Board | None:
    """BO の行を局面にする。形が違えば None。"""
    body = line.removeprefix(BOARD_PREFIX)
    if not line.startswith(BOARD_PREFIX) or len(body) != BOARD_SQUARES:
        return None
    if set(body) - {EMPTY_CHAR, BLACK_CHAR, WHITE_CHAR}:
        return None
    black = sum(1 << i for i, ch in enumerate(body) if ch == BLACK_CHAR)
    white = sum(1 << i for i, ch in enumerate(body) if ch == WHITE_CHAR)
    return Board(black=black, white=white)


def _transform(bits: int, mirror: bool, turns: int) -> int:
    """盤のビットを、左右に裏返してから 90 度ずつ turns 回まわす。"""
    result = 0
    for index in bits_to_indices(bits):
        row, col = divmod(index, BOARD_SIDE)
        if mirror:
            col = BOARD_SIDE - 1 - col
        for _ in range(turns):
            row, col = col, BOARD_SIDE - 1 - row
        result |= 1 << (row * BOARD_SIDE + col)
    return result


def _canonical(board: Board) -> tuple[int, int]:
    """回したり裏返したりして重なる 8 つの局面のうち、決まった 1 つを返す。"""
    return min(
        (_transform(board.black, mirror, turns), _transform(board.white, mirror, turns))
        for mirror in (False, True)
        for turns in range(4)
    )


def enumerate_openings(plies: int) -> list[list[str]]:
    """初期局面から plies 手で行ける局面を、1 つの局面につき 1 つの手の並びで返す。パスのある並びは入れない。"""
    seen: set[tuple[int, int]] = set()
    openings: list[list[str]] = []

    def walk(board: Board, color: str, moves: list[str]) -> None:
        if len(moves) == plies:
            key = _canonical(board)
            if key not in seen and board.moves(color):
                seen.add(key)
                openings.append(moves)
            return
        for index in bits_to_indices(board.moves(color)):
            walk(board.play(color, index), other(color), [*moves, square_name(index)])

    walk(Board.initial(), BLACK, [])
    return openings


def main() -> None:
    parser = argparse.ArgumentParser(description="初期局面から決まった手数で行ける開始局面を並べる")
    parser.add_argument("--plies", type=int, default=DEFAULT_PLIES, help="序盤の手の数 (偶数)")
    args = parser.parse_args()
    if not 2 <= args.plies <= MAX_PLIES or args.plies % 2 != 0:
        parser.error(f"--plies には 2 から {MAX_PLIES} までの偶数を渡してください")
    for moves in enumerate_openings(args.plies):
        sys.stdout.write("".join(moves) + "\n")


if __name__ == "__main__":
    main()
