"""総当たりの履歴。main で総当たりをするたびに 1 回分 (round) を足し、新しい順に MAX_ROUNDS 回分を残す。

履歴の JSON は、前回 Pages に公開したもの (history.json) を取ってきて使う。
自分で書いたものでも、取ってきたものは信用せず、validate_history() で形と値を確かめる。

形:
    {"version": 1, "rounds": [{"commit": "<40 桁の SHA>", "date": "YYYY-MM-DDTHH:MM:SSZ", "results": <結果>}]}
<結果> は league.results の形。
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any

from league.results import ResultsError, validate

HISTORY_VERSION = 1
MAX_ROUNDS = 30
MAX_HISTORY_BYTES = 20_000_000

# 書き出す履歴の大きさの上限。読むときの上限 (MAX_HISTORY_BYTES) より小さくして、次の回で必ず読めるようにする
MAX_SAVED_BYTES = MAX_HISTORY_BYTES // 2
DATE_FORMAT = "%Y-%m-%dT%H:%M:%SZ"

COMMIT_PATTERN = re.compile(r"[0-9a-f]{40}", re.ASCII)
DATE_PATTERN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", re.ASCII)


class HistoryError(Exception):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise HistoryError(message)


def empty_history() -> dict[str, Any]:
    return {"version": HISTORY_VERSION, "rounds": []}


def validate_round(data: Any) -> dict[str, Any]:
    _require(isinstance(data, dict), "round が object でない")
    _require(set(data) == {"commit", "date", "results"}, "round の項目が違う")
    _require(isinstance(data["commit"], str) and COMMIT_PATTERN.fullmatch(data["commit"]) is not None, "commit の形が違う")
    _require(isinstance(data["date"], str) and DATE_PATTERN.fullmatch(data["date"]) is not None, "date の形が違う")
    try:
        datetime.strptime(data["date"], DATE_FORMAT)
    except ValueError as error:
        raise HistoryError(f"date がありえない日時: {data['date']}") from error
    try:
        validate(data["results"])
    except ResultsError as error:
        raise HistoryError(f"commit {data['commit'][:7]} の結果が正しくない: {error}") from error
    return data


def make_round(commit: str, date: str, results: Any) -> dict[str, Any]:
    return validate_round({"commit": commit, "date": date, "results": results})


def validate_history(data: Any) -> dict[str, Any]:
    _require(isinstance(data, dict), "一番外が object でない")
    _require(set(data) == {"version", "rounds"}, "一番外の項目が違う")
    _require(data["version"] == HISTORY_VERSION, "version が違う")
    rounds = data["rounds"]
    _require(isinstance(rounds, list) and len(rounds) <= MAX_ROUNDS, "rounds が違う")
    for item in rounds:
        validate_round(item)
    return data


def size_of(history: dict[str, Any]) -> int:
    return len(json.dumps(history, ensure_ascii=False).encode("utf-8"))


def add_round(history: dict[str, Any], new_round: dict[str, Any], max_bytes: int = MAX_SAVED_BYTES) -> dict[str, Any]:
    """new_round を先頭に足した新しい履歴を返す。元の履歴は変えない。

    同じ commit の回は置き換える。MAX_ROUNDS 回を超えるか、大きさが max_bytes を超える分は、古い回から落とす。
    今回の 1 回分は必ず残す。
    """
    older = [item for item in history["rounds"] if item["commit"] != new_round["commit"]]
    rounds = [new_round, *older][:MAX_ROUNDS]
    while len(rounds) > 1 and size_of({"version": HISTORY_VERSION, "rounds": rounds}) > max_bytes:
        rounds = rounds[:-1]
    return {"version": HISTORY_VERSION, "rounds": rounds}


def load_history(path: Path) -> dict[str, Any]:
    """ファイルが無ければ空の履歴。あるのに読めない・形が違うときは HistoryError (黙って捨てない)。"""
    if not path.exists():
        return empty_history()
    try:
        if path.stat().st_size > MAX_HISTORY_BYTES:
            raise HistoryError(f"{path} が大きすぎる")
        return validate_history(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise HistoryError(f"{path} を読めない: {error}") from error
