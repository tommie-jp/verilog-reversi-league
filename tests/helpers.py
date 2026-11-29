"""試験で使う、本物の合法な棋譜を持つ結果を作る道具。"""

from __future__ import annotations

from league.board import BLACK, WHITE, Board, other, square_name
from league.run import Contestant, round_robin_pairs


def first_legal_game(
    black: str,
    white: str,
    stop_after: int | None = None,
    reason: str = "normal",
    detail: str = "",
) -> dict:
    """毎手、打てるマスのうち番号が一番小さいマスに打つ 1 局 (version 2 の game)。

    stop_after を付けると、その手数で打ち切り、手番の側が reason で負けたことにする。
    """
    board, color, moves = Board.initial(), BLACK, []
    while not board.is_over() and (stop_after is None or len(moves) < stop_after):
        legal = board.moves(color)
        if legal:
            index = (legal & -legal).bit_length() - 1
            board = board.play(color, index)
            moves.append(square_name(index))
        else:
            moves.append("pass")
        color = other(color)
    black_discs, white_discs = board.count(BLACK), board.count(WHITE)
    if reason == "normal":
        winner = "black" if black_discs > white_discs else "white" if white_discs > black_discs else "draw"
    else:
        winner = other(color)  # 手番の側が違反で負け
    return {
        "black": black,
        "white": white,
        "winner": winner,
        "reason": reason,
        "detail": detail,
        "black_discs": black_discs,
        "white_discs": white_discs,
        "plies": len(moves),
        "moves": moves,
    }


def round_robin_results(cpus: list[str], references: list[str]) -> dict:
    """cpus と references の総当たりを、first_legal_game で打った version 2 の結果。"""
    pairs = round_robin_pairs(
        [Contestant(name, "hdl", []) for name in cpus],
        [Contestant(name, "reference", []) for name in references],
    )
    players = {**{name: "hdl" for name in cpus}, **{name: "reference" for name in references}}
    games = [first_legal_game(black.name, white.name) for black, white in pairs]
    return {"version": 2, "challengers": list(cpus), "players": players, "games": games}
