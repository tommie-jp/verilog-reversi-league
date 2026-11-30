"""対局の進み具合。打っている最中の局が、いま何手目でどちらが勝っているかを見る。

league.run --progress <ファイル> が、1 手ごとに 1 行 (JSON Lines) を書き足す。
このモジュールは、その書き足しと、読んで表にすることを受け持つ。

行の形 (event で見分ける。どの行にも、書いた時刻 at (UNIX 時間の秒) が付く):
    {"event": "pairs", "pairs": [["黒の名前", "白の名前"], ...],
     "think_seconds": 60, "limit_seconds": 90}                       最初に 1 回。打つ局の全部と、1 手の持ち時間
                                                                      (think_seconds: CPU が考える時間の上限。
                                                                      null なら CPU の設定のまま。limit_seconds:
                                                                      これを超えると時間切れ。どちらも省ける)
    {"event": "start", "game": 0}                                     1 局の始まり
    {"event": "move", "game": 0, "number": 1, "color": "black", "move": "f5",
     "black_discs": 4, "white_discs": 1, "depth": 7, "time_us": 812345}
                                                                      1 手ごと。game は pairs の中の番号。
                                                                      time_us は考えた時間 (クロックで数えたもの)
    {"event": "end", "game": 0, "winner": "white", "reason": "normal",
     "black_discs": 20, "white_discs": 44}                            1 局の終わり

使い方:
    python3 -m league.progress <ファイル>      いまの進み具合を Markdown の表で出す

    1 分ごとに見るなら: watch -n 60 python3 -m league.progress <ファイル>

終わる時刻の見込みは、その局のここまでの 1 手あたりの時間に、空いている升の数を掛けて出す。
1 手目が終われば出せる (局の始まりの時刻から数える)。
終盤は読み切れて速くなることが多いので、見込みは遅めに出やすい。
"""

from __future__ import annotations

import json
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path

STATE_WAITING = "waiting"
STATE_PLAYING = "playing"
STATE_FINISHED = "finished"

_WINNER_LABELS = {"black": "黒の勝ち", "white": "白の勝ち", "draw": "引き分け"}
_NO_VALUE = "-"
_SQUARES = 64
# 残りがこれより短くなったら、「あと N 秒」と秒で出す
_SECONDS_DISPLAY_LIMIT = 60


class ProgressWriter:
    """進み具合を 1 行ずつ書き足す。同時に打つ局 (スレッド) から呼んでも、行が混ざらない。"""

    def __init__(
        self,
        path: Path,
        clock: Callable[[], float] = time.time,
        think_seconds: float | None = None,
        limit_seconds: float | None = None,
    ) -> None:
        """think_seconds は CPU が考える時間の上限 (None なら CPU の設定のまま)、limit_seconds は時間切れの秒数。"""
        self._path = path
        self._clock = clock
        self._think_seconds = think_seconds
        self._limit_seconds = limit_seconds
        self._lock = threading.Lock()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("", encoding="utf-8")

    def _append(self, event: dict[str, object]) -> None:
        line = json.dumps({**event, "at": self._clock()}, ensure_ascii=False) + "\n"
        with self._lock, self._path.open("a", encoding="utf-8") as file:
            file.write(line)

    def pairs(self, pairs: list[tuple[str, str]]) -> None:
        self._append(
            {
                "event": "pairs",
                "pairs": [list(pair) for pair in pairs],
                "think_seconds": self._think_seconds,
                "limit_seconds": self._limit_seconds,
            }
        )

    def start(self, game: int) -> None:
        self._append({"event": "start", "game": game})

    def move(
        self,
        game: int,
        *,
        number: int,
        color: str,
        move: str,
        black_discs: int,
        white_discs: int,
        depth: int | None,
        time_us: int | None = None,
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
                "time_us": time_us,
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
    # ここまでの手。(打った側, 升の名前か "pass") の並び。盤を描くのに使う
    moves: tuple[tuple[str, str], ...] = ()
    # 局の始まり・最初の手・直前の手を書いた時刻。時刻の無い古い行からは None
    started_at: float | None = None
    first_move_at: float | None = None
    last_move_at: float | None = None
    ended_at: float | None = None  # 局の終わりを書いた時刻

    def duration(self) -> float | None:
        """対戦時間 (秒)。局の始まり (古い行では最初の手) から終わりまで。終わっていなければ None。"""
        start = self.started_at if self.started_at is not None else self.first_move_at
        if self.state != STATE_FINISHED or self.ended_at is None or start is None:
            return None
        return max(0.0, self.ended_at - start)

    def estimated_end(self) -> float | None:
        """終わる時刻の見込み (UNIX 時間の秒)。対局中で、見込みを出せるだけ手が進んでいるときだけ出す。

        局の始まりの時刻があれば 1 手目から、無ければ (古い行) 2 手目から出せる。
        """
        if self.state != STATE_PLAYING or self.last_move_at is None:
            return None
        if self.started_at is not None and self.number >= 1:
            seconds_per_move = (self.last_move_at - self.started_at) / self.number
        elif self.first_move_at is not None and self.number >= 2:
            seconds_per_move = (self.last_move_at - self.first_move_at) / (self.number - 1)
        else:
            return None
        empties = _SQUARES - self.black_discs - self.white_discs
        return self.last_move_at + seconds_per_move * empties


@dataclass(frozen=True)
class Settings:
    """1 手の持ち時間。think_seconds が None なら CPU の設定のまま。どちらも、古い行からは None。"""

    think_seconds: float | None = None
    limit_seconds: float | None = None


def _seconds(value: object) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else None


def settings_of(events: list[dict[str, object]]) -> Settings:
    """最後の pairs の行から、1 手の持ち時間を取り出す。"""
    for event in reversed(events):
        if event.get("event") == "pairs":
            return Settings(_seconds(event.get("think_seconds")), _seconds(event.get("limit_seconds")))
    return Settings()


def _format_seconds(seconds: float) -> str:
    return f"{seconds:g} 秒"


def think_time_label(settings: Settings) -> str | None:
    """1 手の持ち時間を「60 秒 (90 秒を超えると時間切れ)」の形にする。分からなければ None。"""
    if settings.think_seconds is None and settings.limit_seconds is None:
        return None
    think = "CPU の設定のまま" if settings.think_seconds is None else _format_seconds(settings.think_seconds)
    if settings.limit_seconds is None:
        return think
    return f"{think} ({_format_seconds(settings.limit_seconds)}を超えると時間切れ)"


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
    at = event.get("at")
    at = float(at) if isinstance(at, (int, float)) else None
    if kind == "start":
        game = replace(game, state=STATE_PLAYING, started_at=at)
    elif kind == "move":
        game = replace(
            game,
            state=STATE_PLAYING,
            number=event["number"],
            move=event["move"],
            black_discs=event["black_discs"],
            white_discs=event["white_discs"],
            depths={**game.depths, event["color"]: event["depth"]},
            moves=(*game.moves, (event["color"], event["move"])),
            first_move_at=game.first_move_at if game.first_move_at is not None else at,
            last_move_at=at,
        )
    elif kind == "end":
        game = replace(
            game,
            state=STATE_FINISHED,
            ended_at=at,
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


def state_label(game: GameProgress) -> str:
    if game.state == STATE_WAITING:
        return "待ち"
    if game.state == STATE_PLAYING:
        return "対局中"
    label = _WINNER_LABELS.get(game.winner, game.winner)
    return f"終わり ({label})" if game.reason == "normal" else f"終わり ({label}・{game.reason})"


def end_label(end: float | None, now: float) -> str:
    """推定終了時刻を「18:23 JST (あと 14 分)」の形にする。残りが 1 分を切ったら「あと 42 秒」と秒で出す。"""
    if end is None:
        return _NO_VALUE
    left = max(0.0, end - now)
    clock = time.strftime("%H:%M %Z", time.localtime(end))
    if left < _SECONDS_DISPLAY_LIMIT:
        return f"{clock} (あと {int(left)} 秒)"
    return f"{clock} (あと {round(left / 60)} 分)"


def duration_label(seconds: float | None) -> str:
    """対戦時間を「2 分 13 秒」の形にする。"""
    if seconds is None:
        return _NO_VALUE
    total = round(seconds)
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    if hours:
        return f"{hours} 時間 {minutes} 分 {secs} 秒"
    return f"{minutes} 分 {secs} 秒" if minutes else f"{secs} 秒"


def _time_cell(game: GameProgress, now: float) -> str:
    """終わった局は対戦時間、打っている局は推定終了時刻。"""
    if game.state == STATE_FINISHED:
        return f"対戦時間 {duration_label(game.duration())}"
    return end_label(game.estimated_end(), now)


def overall_duration(games: list[GameProgress]) -> float | None:
    """全局が終わっていれば、最初の局の始まりから最後の局の終わりまで (秒)。"""
    if not games or any(game.state != STATE_FINISHED for game in games):
        return None
    starts = [game.started_at if game.started_at is not None else game.first_move_at for game in games]
    ends = [game.ended_at for game in games]
    if None in starts or None in ends:
        return None
    return max(end for end in ends if end is not None) - min(start for start in starts if start is not None)


def _row(number: int, game: GameProgress, now: float) -> str:
    if game.state == STATE_WAITING:
        cells = [_NO_VALUE] * 6
    else:
        cells = [
            str(game.number),
            f"{game.black_discs}-{game.white_discs}",
            game.move or _NO_VALUE,
            *(_NO_VALUE if game.depths[color] is None else str(game.depths[color]) for color in ("black", "white")),
            _time_cell(game, now),
        ]
    return "| " + " | ".join([str(number), game.black, game.white, state_label(game), *cells]) + " |"


def overall_end(games: list[GameProgress]) -> float | None:
    """全部の局が終わる時刻の見込み。待ちの局か、見込みを出せない対局中の局があれば None。"""
    playing = [game for game in games if game.state == STATE_PLAYING]
    ends = [game.estimated_end() for game in playing]
    if not playing or None in ends or any(game.state == STATE_WAITING for game in games):
        return None
    return max(end for end in ends if end is not None)


def render(games: list[GameProgress], now: float | None = None, settings: Settings = Settings()) -> str:
    """局ごとのいまの様子を、Markdown の表にする。"""
    now = time.time() if now is None else now
    think = think_time_label(settings)
    finished = sum(game.state == STATE_FINISHED for game in games)
    playing = sum(game.state == STATE_PLAYING for game in games)
    overall = overall_end(games)
    whole = overall_duration(games)
    lines = [
        f"{len(games)} 局のうち、終わり {finished}・対局中 {playing}・待ち {len(games) - finished - playing}",
        *([f"1 手の持ち時間: {think}"] if think is not None else []),
        *([f"全局の推定終了時刻: {end_label(overall, now)}"] if overall is not None else []),
        *([f"全局の対戦時間: {duration_label(whole)}"] if whole is not None else []),
        "",
        "| 局 | 黒 | 白 | 状態 | 手数 | 石 (黒-白) | 直前の手 | 読み (黒) | 読み (白) | 推定終了時刻・対戦時間 |",
        "| ---: | --- | --- | --- | ---: | --- | --- | ---: | ---: | --- |",
        *(_row(number, game, now) for number, game in enumerate(games, start=1)),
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
    events = read_events(path)
    sys.stdout.write(render(summarize(events), settings=settings_of(events)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
