"""参考の相手「でたらめ」: 合法手から乱数で選ぶ。乱数の種は固定なので、毎回同じ手順になる。"""

import random

from league.board import Board
from league.rup_player import run

SEED = 20261130


def main() -> None:
    rng = random.Random(SEED)

    def choose(_board: Board, _color: str, moves: list[int]) -> int:
        return rng.choice(moves)

    run("random", choose)


if __name__ == "__main__":
    main()
