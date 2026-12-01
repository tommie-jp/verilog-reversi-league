"""打っている最中の進み具合の表を、決まった間隔でログ (標準エラー) に出す。

league.run --report-seconds N が使う。CI (GitHub Actions) のログは実行中も流れるので、
長くかかる対局でも、途中の様子をログで見られる。

GitHub Actions の中 (環境変数 GITHUB_ACTIONS が true) では、表を次の形で出す。
    ::group::進み具合 12:34 JST — 12 局のうち、終わり 3・対局中 4・待ち 5
    ::stop-commands::<その場かぎりの印>
    (表)
    ::<その場かぎりの印>::
    ::endgroup::
表には参加者が付けた CPU の名前が入る。stop-commands で囲んで、名前の中の文字が
ワークフローコマンド (::error:: など) として読まれないようにする。
"""

from __future__ import annotations

import secrets
import sys
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TextIO

from league.progress import read_events, render, settings_of, summarize

JST = timezone(timedelta(hours=9), "JST")


def _clock_label(now: float) -> str:
    return datetime.fromtimestamp(now, JST).strftime("%H:%M JST")


def format_report(table: str, now: float, github: bool, token: str = "") -> str:
    """表 (league.progress.render の出力) を、ログに出す形にする。"""
    if not github:
        return f"\n-- {_clock_label(now)}\n{table}"
    if not token:
        raise ValueError("GitHub Actions の形には、stop-commands の印が要る")
    headline = table.splitlines()[0] if table else ""
    return (
        f"::group::進み具合 {_clock_label(now)} — {headline}\n"
        f"::stop-commands::{token}\n"
        f"{table}"
        f"::{token}::\n"
        "::endgroup::\n"
    )


class ProgressLog:
    """進み具合のファイルを seconds 秒ごとに読み、表をログに出す。stop() で止め、最後の表を出す。"""

    def __init__(
        self,
        path: Path,
        seconds: float,
        stream: TextIO = sys.stderr,
        github: bool = False,
        clock: Callable[[], float] = time.time,
    ) -> None:
        if seconds <= 0:
            raise ValueError("表を出す間隔は 0 秒より長くする")
        self._path = path
        self._seconds = seconds
        self._stream = stream
        self._github = github
        self._clock = clock
        self._stopped = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="progress-log", daemon=True)

    def report(self) -> None:
        """いまの表を 1 回出す。ファイルがまだ無ければ何も出さない。"""
        if not self._path.is_file():
            return
        events = read_events(self._path)
        now = self._clock()
        table = render(summarize(events), now=now, settings=settings_of(events))
        # 印は出すたびに作り直す。CPU の名前から前の印を当てられても、次の表には効かない
        token = secrets.token_hex(16) if self._github else ""
        self._stream.write(format_report(table, now, self._github, token))
        self._stream.flush()

    def _loop(self) -> None:
        while not self._stopped.wait(self._seconds):
            self.report()

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stopped.set()
        if self._thread.is_alive():
            self._thread.join()
        self.report()
