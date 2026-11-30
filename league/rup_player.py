"""標準入出力で RUP を話す Python のプレイヤーの共通部分。

参考の相手 (league/opponents/) は、手の選び方だけを書いて run() に渡す。
"""

from __future__ import annotations

import sys
from collections.abc import Callable
from typing import TextIO

from league.board import BLACK, WHITE, Board, bits_to_indices, other, parse_square, square_name
from league.openings import BOARD_PREFIX, parse_board_line

# (局面, 自分の色, 合法手のマスの番号の並び) から、打つマスの番号を選ぶ
Chooser = Callable[[Board, str, list[int]], int]

CAPABILITIES = "PI VE CA SB SW MO PA BO EB EW ED"


LINE_END = b"\r\n"


class Player:
    def __init__(self, name: str, choose: Chooser, out: TextIO) -> None:
        self._name = name
        self._choose = choose
        self._out = out
        self._board = Board.initial()
        self._color = BLACK
        self._playing = False  # 対局中 (SB・SW から EB・EW・ED まで)
        self._start: Board | None = None  # BO で渡された、次の対局の開始局面

    def _send(self, line: str) -> None:
        self._out.write(line + "\r\n")
        self._out.flush()

    def _move(self) -> None:
        moves = bits_to_indices(self._board.moves(self._color))
        if not moves:
            self._send("PA")
            return
        index = self._choose(self._board, self._color, moves)
        self._board = self._board.play(self._color, index)
        self._send("MO" + square_name(index))

    def handle_raw(self, raw: bytes) -> None:
        """届いた 1 行 (改行を含むバイトの並び) に答える。改行が CR+LF でない行と、行の中に CR がある行は違反。"""
        body = raw[: -len(LINE_END)]
        if not raw.endswith(LINE_END) or b"\r" in body:
            self._send("-00")
            return
        self.handle(body.decode("ascii", errors="replace"))

    def handle(self, line: str) -> None:
        """審判から届いた 1 行 (CR+LF を除いたもの) に答える。"""
        if line == "":
            return
        if line in ("SB", "SW"):
            self._playing = True
            self._board = self._start or Board.initial()
            self._start = None
            self._color = BLACK if line == "SB" else WHITE
            if line == "SB":
                self._move()
        elif line.startswith("MO") and (index := parse_square(line[2:])) is not None:
            if self._playing:  # 対局中でないときの MO・PA は黙って捨てる
                self._board = self._board.play(other(self._color), index)
                self._move()
        elif line == "PA":
            if self._playing:
                self._move()
        elif line == "PI":
            self._send("+PI")
        elif line == "VE":
            self._send("+VE02" + self._name)
        elif line == "CA":
            self._send("+CA " + CAPABILITIES)
        elif line in ("EB", "EW", "ED"):
            self._playing = False
        elif line.startswith(BOARD_PREFIX):
            # 対局中でないときだけ受け取る (RUP §11)。形の違う BO は捨てる
            if not self._playing:
                self._start = parse_board_line(line)
        else:
            self._send("-00")


def run(name: str, choose: Chooser) -> None:
    """標準入力が閉じるまで、1 行ずつ読んで答える。"""
    player = Player(name, choose, sys.stdout)
    for raw in sys.stdin.buffer:
        player.handle_raw(raw)
