"""総当たりの結果が、main の投稿どおりの総当たりになっているかを確かめる。

結果の JSON は、参加者のコードが動くジョブで作られる。league.results の validate() は形と値の範囲だけを見るので、
Pages に出す前に、ここで中身の筋が通っているかを確かめる。
- 参加者と参考の相手が、main の entries/ と参考の相手の一覧に一致する
- 対局の組が、league.run の総当たりの組と過不足なく一致する (同じ組の重複も欠けも許さない)
- 終局 (normal) なら勝ちは石の多いほう。違反で終わったなら引き分けではない

これで防げるのは、ありえない結果を順位表に載せることまで。もっともらしい偽の勝敗までは見分けられない。
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from league.run import Contestant, round_robin_pairs


class AuditError(Exception):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise AuditError(message)


def expected_winner(game: dict[str, Any]) -> str:
    if game["black_discs"] > game["white_discs"]:
        return "black"
    if game["black_discs"] < game["white_discs"]:
        return "white"
    return "draw"


def audit_round_robin(results: dict[str, Any], cpus: list[str], references: list[str]) -> None:
    """results が cpus と references の総当たりでなければ AuditError。results は validate() 済みとする。"""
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
        label = f"{game['black']} (黒) 対 {game['white']} (白)"
        if game["reason"] == "normal":
            _require(game["winner"] == expected_winner(game), f"{label}: 終局なのに勝ちが石の数と合わない")
        else:
            _require(game["winner"] != "draw", f"{label}: 違反で終わったのに引き分けになっている")
