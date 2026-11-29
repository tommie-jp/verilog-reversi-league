"""参考の相手「欲張り」: 返す石が一番多い手を選ぶ。同じ数なら番号の小さいマス。"""

from league.board import Board, flips
from league.rup_player import run


def choose(board: Board, color: str, moves: list[int]) -> int:
    own, opp = board.stones(color)
    return max(moves, key=lambda index: (flips(own, opp, 1 << index).bit_count(), -index))


def main() -> None:
    run("greedy", choose)


if __name__ == "__main__":
    main()
