"""league.history (総当たりの履歴) の試験。"""

import copy
import json
import tempfile
import unittest
from pathlib import Path

from league.history import (
    MAX_ROUNDS,
    HistoryError,
    add_round,
    empty_history,
    load_history,
    make_round,
    validate_history,
)
from tests.test_results import GOOD

SHA_A = "a" * 40
SHA_B = "b" * 40
DATE = "2026-11-30T12:00:00Z"


class HistoryTest(unittest.TestCase):
    def test_new_round_goes_first(self) -> None:
        history = add_round(empty_history(), make_round(SHA_A, DATE, GOOD))
        history = add_round(history, make_round(SHA_B, DATE, GOOD))
        self.assertEqual([r["commit"] for r in history["rounds"]], [SHA_B, SHA_A])

    def test_same_commit_replaces_the_round(self) -> None:
        history = add_round(empty_history(), make_round(SHA_A, DATE, GOOD))
        history = add_round(history, make_round(SHA_A, "2026-12-01T00:00:00Z", GOOD))
        self.assertEqual(len(history["rounds"]), 1)
        self.assertEqual(history["rounds"][0]["date"], "2026-12-01T00:00:00Z")

    def test_old_rounds_are_dropped(self) -> None:
        history = empty_history()
        for i in range(MAX_ROUNDS + 5):
            history = add_round(history, make_round(f"{i:040x}", DATE, GOOD))
        self.assertEqual(len(history["rounds"]), MAX_ROUNDS)
        self.assertEqual(history["rounds"][0]["commit"], f"{MAX_ROUNDS + 4:040x}")

    def test_history_is_trimmed_to_the_size_budget(self) -> None:
        history = empty_history()
        for i in range(10):
            history = add_round(history, make_round(f"{i:040x}", DATE, GOOD), max_bytes=2000)
        self.assertLessEqual(len(json.dumps(history, ensure_ascii=False).encode()), 2000)
        self.assertGreaterEqual(len(history["rounds"]), 1)
        self.assertEqual(history["rounds"][0]["commit"], f"{9:040x}")

    def test_add_round_does_not_change_the_input(self) -> None:
        history = add_round(empty_history(), make_round(SHA_A, DATE, GOOD))
        before = copy.deepcopy(history)
        add_round(history, make_round(SHA_B, DATE, GOOD))
        self.assertEqual(history, before)

    def test_bad_rounds_are_rejected(self) -> None:
        cases = {
            "commit の形": lambda: make_round("xyz", DATE, GOOD),
            "日時の形": lambda: make_round(SHA_A, "2026/11/30", GOOD),
            "ありえない日時": lambda: make_round(SHA_A, "2026-13-45T99:00:00Z", GOOD),
            "commit の末尾の改行": lambda: make_round(SHA_A + "\n", DATE, GOOD),
            "結果の形": lambda: make_round(SHA_A, DATE, {"version": 1}),
        }
        for name, build in cases.items():
            with self.subTest(name=name), self.assertRaises(HistoryError):
                build()

    def test_bad_history_is_rejected(self) -> None:
        good = add_round(empty_history(), make_round(SHA_A, DATE, GOOD))
        cases = {
            "余分な項目": lambda d: d.update(extra=1),
            "version": lambda d: d.update(version=99),
            "rounds が多すぎる": lambda d: d.update(rounds=d["rounds"] * (MAX_ROUNDS + 1)),
            "round の項目": lambda d: d["rounds"][0].update(extra=1),
            "結果の中身": lambda d: d["rounds"][0]["results"]["games"][0].update(winner="me"),
        }
        for name, change in cases.items():
            data = copy.deepcopy(good)
            change(data)
            with self.subTest(name=name), self.assertRaises(HistoryError):
                validate_history(data)

    def test_missing_file_starts_empty(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(load_history(Path(tmp) / "none.json"), empty_history())

    def test_broken_file_is_an_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.json"
            path.write_text("{not json", encoding="utf-8")
            with self.assertRaises(HistoryError):
                load_history(path)

    def test_file_round_trip(self) -> None:
        history = add_round(empty_history(), make_round(SHA_A, DATE, GOOD))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.json"
            path.write_text(json.dumps(history), encoding="utf-8")
            self.assertEqual(load_history(path), history)


if __name__ == "__main__":
    unittest.main()
