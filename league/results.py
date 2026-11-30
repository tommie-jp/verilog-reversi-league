"""対局の結果の JSON の形を決め、確かめ、Markdown の表にする。

対戦の CI (信用しないコードが動く) が作った JSON を、書き込みの CI が受け取って使う。
受け取った JSON は信用せず、validate() で形と値を確かめてから render_markdown() で表にする。

使い方:
    python3 -m league.results validate <JSON>          形と値を確かめる
    python3 -m league.results markdown <JSON>          確かめてから Markdown にして出す
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

from league.referee import MAX_DEPTH, REASONS

# version 1 は棋譜 (moves) なし、version 2 は手ごとの時間 (times_us) なし、version 3 は読みの深さ (depths) なし。
# 読むことはできるが、新しく作るのは version 4
RESULTS_VERSION = 4
SUPPORTED_VERSIONS = (1, 2, 3, 4)
MAX_GAMES = 2000
MAX_DETAIL_CHARS = 200
MAX_PLIES = 128
MAX_FILE_BYTES = 2_000_000
MAX_PLAYERS = 1000

# 参加者の CPU は <GitHub ID>/<CPU 名>、参考の相手は ref/<名前>
PLAYER_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[a-z0-9][a-z0-9_-]{0,31}", re.ASCII)
WINNERS = ("black", "white", "draw")
# 棋譜の 1 手は RUP の座標 (a1〜h8) か、パスの "pass"
MOVE_PATTERN = re.compile(r"[a-h][1-8]|pass", re.ASCII)
GAME_KEYS = frozenset({"black", "white", "winner", "reason", "detail", "black_discs", "white_discs", "plies"})
GAME_KEYS_WITH_MOVES = GAME_KEYS | {"moves"}
GAME_KEYS_WITH_TIMES = GAME_KEYS_WITH_MOVES | {"times_us"}
GAME_KEYS_WITH_DEPTHS = GAME_KEYS_WITH_TIMES | {"depths"}
GAME_KEYS_BY_VERSION = {1: GAME_KEYS, 2: GAME_KEYS_WITH_MOVES, 3: GAME_KEYS_WITH_TIMES, 4: GAME_KEYS_WITH_DEPTHS}
# 1 手の時間 (マイクロ秒) の上限。制限時間 (1 分) より大きくして、手元で制限を延ばした対局も読めるようにする
MAX_TIME_US = 3_600_000_000
KINDS = ("hdl", "reference")

REASON_TEXT = {
    "normal": "終局",
    "illegal_move": "合法でない手",
    "bad_line": "書式の違反",
    "timeout": "時間切れ",
    "no_response": "応答なし",
    "resign": "投了",
}


class ResultsError(Exception):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ResultsError(message)


def _is_int(value: Any, low: int, high: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def _check_detail(value: Any) -> None:
    _require(isinstance(value, str) and len(value) <= MAX_DETAIL_CHARS, "detail が文字列でないか長すぎる")
    _require(all(ch.isprintable() for ch in value), "detail に表示できない文字がある")


def _check_moves(game: dict[str, Any]) -> None:
    moves = game["moves"]
    _require(isinstance(moves, list) and len(moves) == game["plies"], "moves が手数 (plies) と合わない")
    _require(
        all(isinstance(move, str) and MOVE_PATTERN.fullmatch(move) is not None for move in moves),
        "moves に手の形でないものがある",
    )


def _check_times(game: dict[str, Any]) -> None:
    """手ごとの時間。クロックを数えない相手 (参考の相手) の手は None。"""
    times = game["times_us"]
    _require(isinstance(times, list) and len(times) == game["plies"], "times_us が手数 (plies) と合わない")
    _require(
        all(time is None or _is_int(time, 0, MAX_TIME_US) for time in times),
        "times_us に時間の形でないものがある",
    )


def _check_depths(game: dict[str, Any]) -> None:
    """手ごとの読みの深さ。知らせなかった手 (参考の相手・ST を送らない CPU) は None。"""
    depths = game["depths"]
    _require(isinstance(depths, list) and len(depths) == game["plies"], "depths が手数 (plies) と合わない")
    _require(
        all(depth is None or _is_int(depth, 1, MAX_DEPTH) for depth in depths),
        "depths に深さの形でないものがある",
    )


def validate(data: Any) -> dict[str, Any]:
    """結果の JSON を確かめる。形か値が違えば ResultsError。"""
    _require(isinstance(data, dict), "一番外が object でない")
    _require(set(data) == {"version", "challengers", "players", "games"}, "一番外の項目が違う")
    _require(data["version"] in SUPPORTED_VERSIONS, "version が違う")
    game_keys = GAME_KEYS_BY_VERSION[data["version"]]

    players = data["players"]
    _require(isinstance(players, dict) and 0 < len(players) <= MAX_PLAYERS, "players が違う")
    for name, kind in players.items():
        _require(isinstance(name, str) and PLAYER_PATTERN.fullmatch(name) is not None, f"プレイヤーの名前が違う: {name!r}")
        _require(kind in KINDS, f"プレイヤーの種類が違う: {kind!r}")

    challengers = data["challengers"]
    _require(isinstance(challengers, list) and 0 < len(challengers) <= MAX_PLAYERS, "challengers が違う")
    for name in challengers:
        _require(players.get(name) == "hdl", f"challengers に players にない CPU がある: {name!r}")

    games = data["games"]
    _require(isinstance(games, list) and len(games) <= MAX_GAMES, "games が違う")
    for game in games:
        _require(isinstance(game, dict), "game が object でない")
        _require(set(game) == game_keys, "game の項目が違う")
        _require(game["black"] in players and game["white"] in players, "game のプレイヤーが players にない")
        _require(game["black"] != game["white"], "同じプレイヤーどうしの game がある")
        _require(game["winner"] in WINNERS, "winner が違う")
        _require(game["reason"] in REASONS, "reason が違う")
        _check_detail(game["detail"])
        _require(_is_int(game["black_discs"], 0, 64) and _is_int(game["white_discs"], 0, 64), "石の数が違う")
        _require(game["black_discs"] + game["white_discs"] <= 64, "石の数の合計が 64 を超える")
        _require(_is_int(game["plies"], 0, MAX_PLIES), "plies が違う")
        if "moves" in game_keys:
            _check_moves(game)
        if "times_us" in game_keys:
            _check_times(game)
        if "depths" in game_keys:
            _check_depths(game)
    return data


def standings(data: dict[str, Any], name: str) -> dict[str, int]:
    """name の勝ち・負け・引き分けの数と、石の差の合計。"""
    total = {"games": 0, "wins": 0, "losses": 0, "draws": 0, "disc_diff": 0}
    for game in data["games"]:
        if name not in (game["black"], game["white"]):
            continue
        color = "black" if game["black"] == name else "white"
        mine, theirs = (game["black_discs"], game["white_discs"])[:: 1 if color == "black" else -1]
        total["games"] += 1
        total["disc_diff"] += mine - theirs
        if game["winner"] == "draw":
            total["draws"] += 1
        elif game["winner"] == color:
            total["wins"] += 1
        else:
            total["losses"] += 1
    return total


def _escape(text: str) -> str:
    """Markdown の表で意味を持つ文字を、そのまま見える形にする。"""
    for ch in "\\`*_[]<>|#!":
        text = text.replace(ch, "\\" + ch)
    return text


def render_markdown(data: dict[str, Any]) -> str:
    """CPU ごとに分けた結果の表。"""
    lines = ["## 対局の結果", ""]
    for name in data["challengers"]:
        total = standings(data, name)
        lines += [
            f"### {_escape(name)}",
            "",
            f"{total['games']} 局: {total['wins']} 勝 {total['losses']} 敗 {total['draws']} 分、"
            f"石の差の合計 {total['disc_diff']:+d}",
            "",
            "| # | 相手 | 手番 | 結果 | 石 | 終わり方 |",
            "| ---: | --- | --- | --- | --- | --- |",
        ]
        # 番号は games の中の通し番号。成績のページの「対局の一覧」の # と同じになる
        for number, game in enumerate(data["games"], start=1):
            if name not in (game["black"], game["white"]):
                continue
            color = "black" if game["black"] == name else "white"
            opponent = game["white"] if color == "black" else game["black"]
            mine = game["black_discs"] if color == "black" else game["white_discs"]
            theirs = game["white_discs"] if color == "black" else game["black_discs"]
            outcome = "引き分け" if game["winner"] == "draw" else "勝ち" if game["winner"] == color else "負け"
            reason = REASON_TEXT[game["reason"]]
            if game["detail"]:
                reason += f" ({_escape(game['detail'])})"
            turn = "先手 (黒)" if color == "black" else "後手 (白)"
            lines.append(f"| #{number} | {_escape(opponent)} | {turn} | {outcome} | {mine}-{theirs} | {reason} |")
        lines.append("")
    return "\n".join(lines)


def load(path: Path) -> dict[str, Any]:
    try:
        if path.stat().st_size > MAX_FILE_BYTES:
            raise ResultsError(f"{path} が大きすぎる")
        return validate(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ResultsError(f"{path} を読めない: {error}") from error


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[0] not in ("validate", "markdown"):
        print(__doc__, file=sys.stderr)
        return 64
    try:
        data = load(Path(argv[1]))
    except ResultsError as error:
        print(f"エラー: 結果の JSON が正しくない: {error}", file=sys.stderr)
        return 1
    if argv[0] == "markdown":
        print(render_markdown(data))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
