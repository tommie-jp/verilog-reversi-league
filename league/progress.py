"""対局の進み具合。打っている最中の局が、いま何手目でどちらが勝っているかを見る。

league.run --progress <ファイル> が、1 手ごとに 1 行 (JSON Lines) を書き足す。
このモジュールは、その書き足しと、読んで表にすることを受け持つ。

行の形 (event で見分ける):
    {"event": "pairs", "pairs": [["黒の名前", "白の名前"], ...]}   最初に 1 回。打つ局の全部
    {"event": "move", "game": 0, "number": 1, "color": "black", "move": "f5",
     "black_discs": 4, "white_discs": 1, "depth": 7}                  1 手ごと。game は pairs の中の番号
    {"event": "end", "game": 0, "winner": "white", "reason": "normal",
     "black_discs": 20, "white_discs": 44}                            1 局の終わり

使い方:
    python3 -m league.progress <ファイル>      いまの進み具合を Markdown の表で出す
    1 分ごとに見るなら: watch -n 60 python3 -m league.progress <ファイル>
"""

from __future__ import annotations

import json
import sys
import threading
from dataclasses import dataclass, field, replace
from pathlib import Path

STATE_WAITING = "waiting"
STATE_PLAYING = "playing"
STATE_FINISHED = "finished"

_WINNER_LABELS = {"black": "黒の勝ち", "white": "白の勝ち", "draw": "引き分け"}
_NO_VALUE = "-"


class ProgressWriter:
    """進み具合を 1 行ずつ書き足す。同時に打つ局 (スレッド) から呼んでも、行が混ざらない。"""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("", encoding="utf-8")

    def _append(self, event: dict[str, object]) -> None:
        line = json.dumps(event, ensure_ascii=False) + "\n"
        with self._lock, self._path.open("a", encoding="utf-8") as file:
            file.write(line)

    def pairs(self, pairs: list[tuple[str, str]]) -> None:
        self._append({"event": "pairs", "pairs": [list(pair) for pair in pairs]})

    def move(
        self, game: int, *, number: int, color: str, move: str, black_discs: int, white_discs: int, depth: int | None
    ) -> None:
        self._append(
            {
                "event": "move",
                "game": game,
                "number": number,
                "color": color,
                "move": move,
                "black_discs": black_discs,
                "white_discs": white_discs,
                "depth": depth,
            }
        )

    def end(self, game: int, *, winner: str, reason: str, black_discs: int, white_discs: int) -> None:
        self._append(
            {
                "event": "end",
                "game": game,
                "winner": winner,
                "reason": reason,
                "black_discs": black_discs,
                "white_discs": white_discs,
            }
        )


@dataclass(frozen=True)
class GameProgress:
    black: str
    white: str
    state: str = STATE_WAITING
    number: int = 0  # 打ち終わった手の数 (パスも数える)
    move: str = ""  # 直前の手
    black_discs: int = 2
    white_discs: int = 2
    # 色ごとの、直前の手で知らせた読みの深さ。知らせなければ None
    depths: dict[str, int | None] = field(default_factory=lambda: {"black": None, "white": None})
    winner: str = ""
    reason: str = ""


def read_events(path: Path) -> list[dict[str, object]]:
    """進み具合のファイルを読む。書きかけの最後の行は飛ばす。"""
    events: list[dict[str, object]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            events.append(event)
    return events


def _apply(games: list[GameProgress], event: dict[str, object]) -> list[GameProgress]:
    kind = event.get("event")
    if kind == "pairs":
        return [GameProgress(black=black, white=white) for black, white in event["pairs"]]
    index = event.get("game")
    if not isinstance(index, int) or not 0 <= index < len(games):
        return games
    game = games[index]
    if kind == "move":
        game = replace(
            game,
            state=STATE_PLAYING,
            number=event["number"],
            move=event["move"],
            black_discs=event["black_discs"],
            white_discs=event["white_discs"],
            depths={**game.depths, event["color"]: event["depth"]},
        )
    elif kind == "end":
        game = replace(
            game,
            state=STATE_FINISHED,
            winner=event["winner"],
            reason=event["reason"],
            black_discs=event["black_discs"],
            white_discs=event["white_discs"],
        )
    return [*games[:index], game, *games[index + 1 :]]


def summarize(events: list[dict[str, object]]) -> list[GameProgress]:
    """行の並びから、局ごとのいまの様子を作る。"""
    games: list[GameProgress] = []
    for event in events:
        games = _apply(games, event)
    return games


def _state_label(game: GameProgress) -> str:
    if game.state == STATE_WAITING:
        return "待ち"
    if game.state == STATE_PLAYING:
        return "対局中"
    label = _WINNER_LABELS.get(game.winner, game.winner)
    return f"終わり ({label})" if game.reason == "normal" else f"終わり ({label}・{game.reason})"


def _row(number: int, game: GameProgress) -> str:
    if game.state == STATE_WAITING:
        cells = [_NO_VALUE] * 5
    else:
        cells = [
            str(game.number),
            f"{game.black_discs}-{game.white_discs}",
            game.move or _NO_VALUE,
            *(_NO_VALUE if game.depths[color] is None else str(game.depths[color]) for color in ("black", "white")),
        ]
    return "| " + " | ".join([str(number), game.black, game.white, _state_label(game), *cells]) + " |"


def render(games: list[GameProgress]) -> str:
    """局ごとのいまの様子を、Markdown の表にする。"""
    finished = sum(game.state == STATE_FINISHED for game in games)
    playing = sum(game.state == STATE_PLAYING for game in games)
    lines = [
        f"{len(games)} 局のうち、終わり {finished}・対局中 {playing}・待ち {len(games) - finished - playing}",
        "",
        "| 局 | 黒 | 白 | 状態 | 手数 | 石 (黒-白) | 直前の手 | 読み (黒) | 読み (白) |",
        "| ---: | --- | --- | --- | ---: | --- | --- | ---: | ---: |",
        *(_row(number, game) for number, game in enumerate(games, start=1)),
    ]
    return "\n".join(lines) + "\n"


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 64
    path = Path(argv[0])
    if not path.is_file():
        print(f"エラー: {path} がありません。対局がまだ始まっていません", file=sys.stderr)
        return 1
    sys.stdout.write(render(summarize(read_events(path))))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
