"""league.results (結果の JSON の検証と表) の試験。"""

import copy
import unittest

from league.results import MAX_TIME_US, ResultsError, render_markdown, standings, validate
from tests.helpers import round_robin_results

GOOD = {
    "version": 1,
    "challengers": ["alice/01-verilog-legal-min"],
    "players": {"alice/01-verilog-legal-min": "hdl", "ref/random": "reference"},
    "games": [
        {
            "black": "alice/01-verilog-legal-min",
            "white": "ref/random",
            "winner": "black",
            "reason": "normal",
            "detail": "",
            "black_discs": 40,
            "white_discs": 24,
            "plies": 60,
        },
        {
            "black": "ref/random",
            "white": "alice/01-verilog-legal-min",
            "winner": "black",
            "reason": "timeout",
            "detail": "alice/01-verilog-legal-min が答えない",
            "black_discs": 3,
            "white_discs": 2,
            "plies": 1,
        },
    ],
}


def broken(change) -> dict:
    data = copy.deepcopy(GOOD)
    change(data)
    return data


V2 = {
    "version": 2,
    "challengers": ["alice/01-verilog-legal-min"],
    "players": {"alice/01-verilog-legal-min": "hdl", "ref/random": "reference"},
    "games": [
        {
            "black": "alice/01-verilog-legal-min",
            "white": "ref/random",
            "winner": "white",
            "reason": "timeout",
            "detail": "",
            "black_discs": 4,
            "white_discs": 1,
            "plies": 2,
            "moves": ["f5", "pass"],
        }
    ],
}


def v3() -> dict:
    """version 3 の結果。手ごとの時間 (マイクロ秒。測れない相手は null) が付く。"""
    data = copy.deepcopy(V2)
    data["version"] = 3
    data["games"][0]["times_us"] = [523, None]
    return data


def v4() -> dict:
    """version 4 の結果。手ごとの読みの深さ (知らせない手は null) が付く。"""
    data = v3()
    data["version"] = 4
    data["games"][0]["depths"] = [10, None]
    return data


class ResultsTest(unittest.TestCase):
    def test_good_results_pass(self) -> None:
        self.assertEqual(validate(copy.deepcopy(GOOD)), GOOD)

    def test_bad_results_are_rejected(self) -> None:
        cases = {
            "余分な項目": lambda d: d.update(extra=1),
            "名前の形": lambda d: d["players"].update({"<script>/x": "hdl"}),
            "知らない挑戦者": lambda d: d["challengers"].append("bob/x"),
            "知らない理由": lambda d: d["games"][0].update(reason="cheat"),
            "石の数": lambda d: d["games"][0].update(black_discs=65),
            "石の合計": lambda d: d["games"][0].update(black_discs=40, white_discs=40),
            "真偽値の石": lambda d: d["games"][0].update(black_discs=True),
            "制御文字": lambda d: d["games"][0].update(detail="a\x1b[31m"),
            "長い detail": lambda d: d["games"][0].update(detail="x" * 500),
            "知らないプレイヤー": lambda d: d["games"][0].update(white="bob/x"),
            "名前の末尾の改行": lambda d: d["players"].update({"bob/x\n": "hdl"}),
        }
        for name, change in cases.items():
            with self.subTest(name=name), self.assertRaises(ResultsError):
                validate(broken(change))

    def test_version_2_results_with_moves_pass(self) -> None:
        validate(copy.deepcopy(V2))

    def test_bad_moves_are_rejected(self) -> None:
        cases = {
            "棋譜が無い": lambda d: d["games"][0].pop("moves"),
            "マスの形": lambda d: d["games"][0]["moves"].__setitem__(0, "z9"),
            "手数と合わない": lambda d: d["games"][0]["moves"].append("pass"),
            "文字列でない手": lambda d: d["games"][0]["moves"].__setitem__(0, 5),
            "version 1 に棋譜": lambda d: d.update(version=1),
            "version 3 なのに時間が無い": lambda d: d.update(version=3),
            "知らない version": lambda d: d.update(version=5),
        }
        for name, change in cases.items():
            data = copy.deepcopy(V2)
            change(data)
            with self.subTest(name=name), self.assertRaises(ResultsError):
                validate(data)

    def test_version_3_results_with_times_pass(self) -> None:
        validate(v3())

    def test_version_2_results_with_times_are_rejected(self) -> None:
        data = v3()
        data["version"] = 2
        with self.assertRaises(ResultsError):
            validate(data)

    def test_bad_times_are_rejected(self) -> None:
        cases = {
            "時間が無い": lambda g: g.pop("times_us"),
            "手数と合わない": lambda g: g["times_us"].append(1),
            "負の時間": lambda g: g["times_us"].__setitem__(0, -1),
            "大きすぎる時間": lambda g: g["times_us"].__setitem__(0, MAX_TIME_US + 1),
            "整数でない時間": lambda g: g["times_us"].__setitem__(0, 1.5),
            "真偽値の時間": lambda g: g["times_us"].__setitem__(0, True),
        }
        for name, change in cases.items():
            data = v3()
            change(data["games"][0])
            with self.subTest(name=name), self.assertRaises(ResultsError):
                validate(data)

    def test_version_4_results_with_depths_pass(self) -> None:
        validate(v4())

    def test_version_3_results_with_depths_are_rejected(self) -> None:
        data = v4()
        data["version"] = 3
        with self.assertRaises(ResultsError):
            validate(data)

    def test_bad_depths_are_rejected(self) -> None:
        cases = {
            "深さが無い": lambda g: g.pop("depths"),
            "手数と合わない": lambda g: g["depths"].append(1),
            "0 手": lambda g: g["depths"].__setitem__(0, 0),
            "深すぎる": lambda g: g["depths"].__setitem__(0, 65),
            "文字列の深さ": lambda g: g["depths"].__setitem__(0, "10"),
            "真偽値の深さ": lambda g: g["depths"].__setitem__(0, True),
        }
        for name, change in cases.items():
            data = v4()
            change(data["games"][0])
            with self.subTest(name=name), self.assertRaises(ResultsError):
                validate(data)

    def test_standings(self) -> None:
        total = standings(GOOD, "alice/01-verilog-legal-min")
        self.assertEqual(total, {"games": 2, "wins": 1, "losses": 1, "draws": 0, "disc_diff": 16 - 1})

    def test_markdown_escapes_details(self) -> None:
        data = broken(lambda d: d["games"][1].update(detail="| <b>x</b> `y`"))
        text = render_markdown(validate(data))
        self.assertIn("\\| \\<b\\>x\\</b\\> \\`y\\`", text)
        self.assertIn("### alice/01-verilog-legal-min", text)
        self.assertIn("2 局: 1 勝 1 敗 0 分", text)

    def test_markdown_numbers_games_in_results_order(self) -> None:
        # 番号は games の中の通し番号。CPU ごとの表に分けても、成績のページの # と同じ番号になる
        data = round_robin_results(["alice/a", "bob/b"], ["ref/random"])
        text = render_markdown(validate(data))
        rows = [line for line in text.splitlines() if line.startswith("| #")]
        self.assertEqual(text.count("| # | 相手 | 手番 |"), 2)
        for number, game in enumerate(data["games"], start=1):
            for name in (game["black"], game["white"]):
                if name in data["challengers"]:
                    self.assertTrue(any(row.startswith(f"| #{number} |") for row in rows), (number, name))
        alice_rows = text.split("### bob/b")[0]
        self.assertIn("| #1 |", alice_rows)


if __name__ == "__main__":
    unittest.main()
