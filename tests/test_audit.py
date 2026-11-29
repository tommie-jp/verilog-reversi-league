"""league.audit (総当たりの結果が main の投稿どおりかの確認) の試験。"""

import copy
import unittest

from league.audit import AuditError, audit_round_robin
from league.results import validate
from tests.helpers import first_legal_game, round_robin_results
from tests.test_site import RESULTS

CPUS = ["alice/a", "bob/b"]
REFS = ["ref/random"]
GOOD = round_robin_results(CPUS, REFS)


def broken(change) -> dict:
    data = copy.deepcopy(GOOD)
    change(data)
    return data


def swap_first_move(data: dict) -> None:
    data["games"][0]["moves"][0] = "a1"


def truncate_as_normal(data: dict) -> None:
    short = first_legal_game("alice/a", "bob/b", stop_after=10)
    data["games"][0] = {**short, "reason": "normal"}


def wrong_violation_winner(data: dict) -> None:
    game = first_legal_game("alice/a", "bob/b", stop_after=7, reason="timeout")
    data["games"][0] = {**game, "winner": "white" if game["winner"] == "black" else "black"}


def drop_moves(data: dict) -> None:
    for game in data["games"]:
        del game["moves"]
    data["version"] = 1


class AuditTest(unittest.TestCase):
    def test_fixture_is_valid(self) -> None:
        validate(copy.deepcopy(GOOD))

    def test_expected_round_robin_passes(self) -> None:
        audit_round_robin(GOOD, CPUS, REFS)

    def test_order_of_games_does_not_matter(self) -> None:
        audit_round_robin(broken(lambda d: d["games"].reverse()), CPUS, REFS)

    def test_violation_ending_passes_when_the_loser_is_the_side_to_move(self) -> None:
        data = broken(lambda d: d["games"].__setitem__(0, first_legal_game("alice/a", "bob/b", 7, "timeout")))
        audit_round_robin(data, CPUS, REFS)

    def test_bad_results_are_rejected(self) -> None:
        cases = {
            "知らない参加者": lambda d: d["players"].update({"mallory/x": "hdl"}),
            "足りない参加者": lambda d: d["players"].pop("bob/b"),
            "challengers が違う": lambda d: d.update(challengers=["alice/a"]),
            "対局の重複": lambda d: d["games"].append(copy.deepcopy(d["games"][0])),
            "対局の欠け": lambda d: d["games"].pop(),
            "石の数が棋譜と合わない": lambda d: d["games"][0].update(black_discs=d["games"][0]["black_discs"] + 1),
            "勝ちが棋譜と合わない": lambda d: d["games"][0].update(
                winner="white" if d["games"][0]["winner"] == "black" else "black"
            ),
            "合法でない手": swap_first_move,
            "終わっていないのに終局": truncate_as_normal,
            "違反の勝ちが手番と合わない": wrong_violation_winner,
            "棋譜が無い (version 1)": drop_moves,
        }
        for name, change in cases.items():
            with self.subTest(name=name), self.assertRaises(AuditError):
                audit_round_robin(broken(change), CPUS, REFS)

    def test_version_1_results_are_still_valid_but_not_audited(self) -> None:
        validate(copy.deepcopy(RESULTS))
        with self.assertRaises(AuditError):
            audit_round_robin(RESULTS, CPUS, REFS)


if __name__ == "__main__":
    unittest.main()
