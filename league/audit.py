"""総当たりの結果が、main の投稿どおりの総当たりになっているかを確かめる。

結果の JSON は、参加者のコードが動くジョブで作られる。league.results の validate() は形と値の範囲だけを見るので、
Pages に出す前に、ここで中身の筋が通っているかを確かめる。
- 参加者と参考の相手が、main の entries/ と参考の相手の一覧に一致する
- 対局の組が、league.run の総当たりの組と過不足なく一致する (同じ組の重複も欠けも許さない)
- 棋譜を初期局面から打ち直し、どの手も合法 (パスは打てる手がないときだけ) で、最後の石の数が記録と合う
- 終局 (normal) なら盤が本当に終わっていて、勝ちは石の多いほう
- 違反で終わったなら盤はまだ終わっておらず、負けは次の手番の側

これで、ありえない結果や棋譜と食い違う結果は順位表に載らない。
ただし、どちらの CPU が本当にその手を打ったかまでは確かめられない (合法な偽の棋譜は見分けられない)。
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from league.board import BLACK, WHITE, Board, other, parse_square
from league.run import Contestant, round_robin_pairs


class AuditError(Exception):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise AuditError(message)


def replay(moves: list[str], label: str) -> tuple[Board, str]:
    """棋譜を初期局面から打ち直し、(最後の局面, 次の手番) を返す。合法でない手があれば AuditError。"""
    board, color = Board.initial(), BLACK
    for number, move in enumerate(moves, start=1):
        _require(not board.is_over(), f"{label}: 終局のあとに {number} 手目がある")
        if move == "pass":
            _require(board.moves(color) == 0, f"{label}: {number} 手目は打てる手があるのにパス")
        else:
            index = parse_square(move)
            _require(index is not None and board.is_legal(color, index), f"{label}: {number} 手目の {move} は合法手でない")
            board = board.play(color, index)
        color = other(color)
    return board, color


def winner_by_discs(board: Board) -> str:
    black, white = board.count(BLACK), board.count(WHITE)
    return "black" if black > white else "white" if white > black else "draw"


def audit_game(game: dict[str, Any]) -> None:
    label = f"{game['black']} (黒) 対 {game['white']} (白)"
    board, to_move = replay(game["moves"], label)
    discs = (board.count(BLACK), board.count(WHITE))
    _require(discs == (game["black_discs"], game["white_discs"]), f"{label}: 石の数が棋譜と合わない")
    if game["reason"] == "normal":
        _require(board.is_over(), f"{label}: 終局になっているが、棋譜の盤はまだ終わっていない")
        _require(game["winner"] == winner_by_discs(board), f"{label}: 勝ちが石の数と合わない")
    else:
        _require(not board.is_over(), f"{label}: 違反で終わったことになっているが、棋譜の盤は終わっている")
        _require(game["winner"] == other(to_move), f"{label}: 違反の負けが次の手番の側になっていない")


def audit_round_robin(results: dict[str, Any], cpus: list[str], references: list[str]) -> None:
    """results が cpus と references の総当たりでなければ AuditError。results は validate() 済みとする。"""
    _require(results["version"] >= 2, "棋譜 (moves) の無い結果は確かめられない")
    expected_players = {**{name: "hdl" for name in cpus}, **{name: "reference" for name in references}}
    _require(results["players"] == expected_players, "参加者と参考の相手が main の投稿と一致しない")
    _require(results["challengers"] == cpus, "challengers が main の対戦に出す CPU と一致しない")

    pairs = round_robin_pairs(
        [Contestant(name, "hdl", []) for name in cpus],
        [Contestant(name, "reference", []) for name in references],
    )
    expected_games = Counter((black.name, white.name) for black, white in pairs)
    actual_games = Counter((game["black"], game["white"]) for game in results["games"])
    _require(actual_games == expected_games, "対局の組が総当たりの組と一致しない (重複か欠けがある)")

    for game in results["games"]:
        audit_game(game)
