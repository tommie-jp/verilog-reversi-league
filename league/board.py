"""リバーシの規則。

盤は黒と白の 2 つの 64 ビットの整数 (ビットボード) で表す。
ビットの番号は row * 8 + col (a1 = 0, h1 = 7, a8 = 56, h8 = 63)。RUP §8 の座標と同じ向き。
見本の Verilog (examples/01-verilog-legal-min/) も同じ表し方をしている。
"""

from __future__ import annotations

from dataclasses import dataclass

BLACK = "black"
WHITE = "white"

FULL = (1 << 64) - 1
FILE_A = 0x0101010101010101
FILE_H = 0x8080808080808080

# 8 方向の (ずらすビット数, ずらしたあとに消す列)。左右に回り込んだビットを消す
DIRECTIONS = (
    (1, FILE_A),  # 右 (col + 1)
    (-1, FILE_H),  # 左 (col - 1)
    (8, 0),  # 下 (row + 1)
    (-8, 0),  # 上 (row - 1)
    (9, FILE_A),  # 右下
    (7, FILE_H),  # 左下
    (-7, FILE_A),  # 右上
    (-9, FILE_H),  # 左上
)

# 一直線に並ぶ相手の石は最大 6 個
MAX_RUN = 6


def other(color: str) -> str:
    return WHITE if color == BLACK else BLACK


def _shift(bits: int, amount: int, mask: int) -> int:
    moved = bits << amount if amount > 0 else bits >> -amount
    return moved & FULL & ~mask


def _run(seed: int, filler: int, amount: int, mask: int) -> int:
    """seed から amount の向きに続く filler の石の並びを返す。"""
    run = _shift(seed, amount, mask) & filler
    for _ in range(MAX_RUN - 1):
        run |= _shift(run, amount, mask) & filler
    return run


def legal_moves(own: int, opp: int) -> int:
    """own の手番で打てるマスのビットを返す。"""
    empty = ~(own | opp) & FULL
    moves = 0
    for amount, mask in DIRECTIONS:
        moves |= _shift(_run(own, opp, amount, mask), amount, mask) & empty
    return moves


def flips(own: int, opp: int, move: int) -> int:
    """own が move (1 ビット) に打ったときに返る opp の石のビットを返す。"""
    flipped = 0
    for amount, mask in DIRECTIONS:
        run = _run(move, opp, amount, mask)
        if _shift(run, amount, mask) & own:
            flipped |= run
    return flipped


def bits_to_indices(bits: int) -> list[int]:
    return [i for i in range(64) if bits >> i & 1]


def square_name(index: int) -> str:
    """マスの番号を RUP の座標 (例: d3) にする。"""
    return "abcdefgh"[index % 8] + "12345678"[index // 8]


def parse_square(text: str) -> int | None:
    """RUP の座標 (例: d3) をマスの番号にする。形が違えば None。"""
    if len(text) != 2 or text[0] not in "abcdefgh" or text[1] not in "12345678":
        return None
    return (ord(text[1]) - ord("1")) * 8 + (ord(text[0]) - ord("a"))


@dataclass(frozen=True)
class Board:
    """局面。変えずに、打つたびに新しい Board を返す。"""

    black: int
    white: int

    @staticmethod
    def initial() -> Board:
        # d4・e5 が白、e4・d5 が黒 (RUP §8)
        return Board(black=(1 << 28) | (1 << 35), white=(1 << 27) | (1 << 36))

    def stones(self, color: str) -> tuple[int, int]:
        """(color の石, 相手の石) を返す。"""
        return (self.black, self.white) if color == BLACK else (self.white, self.black)

    def moves(self, color: str) -> int:
        own, opp = self.stones(color)
        return legal_moves(own, opp)

    def is_legal(self, color: str, index: int) -> bool:
        return 0 <= index < 64 and bool(self.moves(color) >> index & 1)

    def play(self, color: str, index: int) -> Board:
        """color が index に打った後の局面を返す。合法手でなければ ValueError。"""
        if not self.is_legal(color, index):
            raise ValueError(f"{color} は {square_name(index)} に打てない")
        own, opp = self.stones(color)
        move = 1 << index
        flipped = flips(own, opp, move)
        own, opp = own | move | flipped, opp & ~flipped
        return Board(own, opp) if color == BLACK else Board(opp, own)

    def is_over(self) -> bool:
        return self.moves(BLACK) == 0 and self.moves(WHITE) == 0

    def count(self, color: str) -> int:
        own, _ = self.stones(color)
        return own.bit_count()
