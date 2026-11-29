"""league.audit (総当たりの結果が main の投稿どおりかの確認) の試験。"""

import copy
import unittest

from league.audit import AuditError, audit_round_robin
from tests.test_site import RESULTS, game

CPUS = ["alice/a", "bob/b"]
REFS = ["ref/random"]


def broken(change) -> dict:
    data = copy.deepcopy(RESULTS)
    change(data)
    return data


class AuditTest(unittest.TestCase):
    def test_expected_round_robin_passes(self) -> None:
        audit_round_robin(RESULTS, CPUS, REFS)

    def test_order_of_games_does_not_matter(self) -> None:
        audit_round_robin(broken(lambda d: d["games"].reverse()), CPUS, REFS)

    def test_bad_results_are_rejected(self) -> None:
        cases = {
            "知らない参加者": lambda d: d["players"].update({"mallory/x": "hdl"}),
            "足りない参加者": lambda d: d["players"].pop("bob/b"),
            "challengers が違う": lambda d: d.update(challengers=["alice/a"]),
            "対局の重複": lambda d: d["games"].append(copy.deepcopy(d["games"][0])),
            "対局の欠け": lambda d: d["games"].pop(),
            "勝敗と石が食い違う": lambda d: d["games"][0].update(winner="black", black_discs=0, white_discs=64),
            "終局なのに引き分けでない": lambda d: d["games"][1].update(winner="black"),
            "違反なのに引き分け": lambda d: d["games"][5].update(winner="draw"),
        }
        for name, change in cases.items():
            with self.subTest(name=name), self.assertRaises(AuditError):
                audit_round_robin(broken(change), CPUS, REFS)

    def test_extra_game_between_same_owner_is_rejected(self) -> None:
        data = copy.deepcopy(RESULTS)
        data["players"]["alice/c"] = "hdl"
        data["challengers"].append("alice/c")
        data["games"].append(game("alice/a", "alice/c", "black", 40, 24))
        with self.assertRaises(AuditError):
            audit_round_robin(data, [*CPUS, "alice/c"], REFS)


if __name__ == "__main__":
    unittest.main()
