"""league.run (総当たりの組み合わせ) の試験。"""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from league.history import add_round, empty_history, make_round
from league.opponents import REFERENCE_OPPONENTS
from league.results import validate
from league.run import Contestant, challenge_pairs, play_pairs, previous_ranks, rank_order, round_robin_pairs


def hdl(name: str) -> Contestant:
    return Contestant(name, "hdl", ["true"])


def ref(name: str) -> Contestant:
    return Contestant(name, "reference", ["true"])


def names(pairs) -> list[tuple[str, str]]:
    return [(black.name, white.name) for black, white in pairs]


class RoundRobinTest(unittest.TestCase):
    def test_each_pair_plays_twice_with_colors_swapped(self) -> None:
        pairs = names(round_robin_pairs([hdl("alice/a"), hdl("bob/b")], []))
        self.assertEqual(pairs, [("alice/a", "bob/b"), ("bob/b", "alice/a")])

    def test_same_owner_plays_too(self) -> None:
        pairs = names(round_robin_pairs([hdl("alice/a"), hdl("alice/b"), hdl("bob/c")], []))
        self.assertIn(("alice/a", "alice/b"), pairs)
        self.assertIn(("alice/b", "alice/a"), pairs)
        self.assertEqual(len(pairs), 6)

    def test_every_cpu_plays_every_reference_but_references_do_not_play_each_other(self) -> None:
        pairs = names(round_robin_pairs([hdl("alice/a")], [ref("ref/random"), ref("ref/greedy")]))
        self.assertEqual(
            pairs,
            [
                ("alice/a", "ref/random"),
                ("ref/random", "alice/a"),
                ("alice/a", "ref/greedy"),
                ("ref/greedy", "alice/a"),
            ],
        )

    def test_challengers_play_each_other_only_when_asked(self) -> None:
        challengers = [hdl("alice/a"), hdl("alice/b")]
        alone = names(challenge_pairs(challengers, [ref("ref/random")]))
        self.assertNotIn(("alice/a", "alice/b"), alone)
        self.assertEqual(len(alone), 4)
        together = names(challenge_pairs(challengers, [ref("ref/random")], among_challengers=True))
        self.assertEqual(together[:2], [("alice/b", "alice/a"), ("alice/a", "alice/b")])
        self.assertEqual(len(together), 6)

    def test_games_among_challengers_come_first_latest_challengers_first(self) -> None:
        # 両方が考える長い局から打ち始め、後に並ぶ CPU どうしの組を一番先にする
        challengers = [hdl("alice/01"), hdl("alice/03"), hdl("alice/04")]
        pairs = names(challenge_pairs(challengers, [ref("ref/random")], among_challengers=True))
        self.assertEqual(
            pairs[:6],
            [
                ("alice/04", "alice/03"),
                ("alice/03", "alice/04"),
                ("alice/04", "alice/01"),
                ("alice/01", "alice/04"),
                ("alice/03", "alice/01"),
                ("alice/01", "alice/03"),
            ],
        )
        self.assertEqual(len(pairs), 6 + 3 * 2)

    def test_without_opponents_only_challengers_play_each_other(self) -> None:
        challengers = [hdl("alice/a"), hdl("alice/b")]
        pairs = names(challenge_pairs(challengers, [], among_challengers=True))
        self.assertEqual(pairs, [("alice/b", "alice/a"), ("alice/a", "alice/b")])

    def test_no_pair_is_played_twice(self) -> None:
        cpus = [hdl("alice/a"), hdl("bob/b"), hdl("carol/c")]
        pairs = names(round_robin_pairs(cpus, [ref("ref/random")]))
        self.assertEqual(len(pairs), len(set(pairs)))
        self.assertEqual(len(pairs), 3 * 2 + 3 * 2)


class RankOrderTest(unittest.TestCase):
    CPUS = [hdl("alice/a"), hdl("bob/b"), hdl("carol/c"), hdl("dave/new")]

    def test_pairs_of_higher_ranked_cpus_come_first(self) -> None:
        # 前回の順位: carol 1 位、alice 2 位、bob 3 位。dave は新しく、順位なし
        ranks = {"carol/c": 1, "alice/a": 2, "bob/b": 3}
        pairs = names(round_robin_pairs(self.CPUS, [], ranks))
        couples = [frozenset(pair) for pair in pairs[::2]]
        self.assertEqual(
            couples,
            [
                frozenset({"carol/c", "alice/a"}),  # 1 位と 2 位
                frozenset({"carol/c", "bob/b"}),  # 1 位と 3 位
                frozenset({"alice/a", "bob/b"}),  # 2 位と 3 位
                frozenset({"carol/c", "dave/new"}),  # 順位なしとの組は後。その中では相手の順位の順
                frozenset({"alice/a", "dave/new"}),
                frozenset({"bob/b", "dave/new"}),
            ],
        )

    def test_both_colors_of_a_pair_stay_together(self) -> None:
        pairs = names(round_robin_pairs(self.CPUS, [], {"carol/c": 1}))
        for first, second in zip(pairs[::2], pairs[1::2]):
            self.assertEqual(first, (second[1], second[0]))

    def test_reference_games_come_last_in_order_of_the_cpu_rank(self) -> None:
        ranks = {"bob/b": 1, "alice/a": 2}
        pairs = names(round_robin_pairs([hdl("alice/a"), hdl("bob/b")], [ref("ref/random")], ranks))
        self.assertEqual(
            pairs,
            [
                ("alice/a", "bob/b"),
                ("bob/b", "alice/a"),
                ("bob/b", "ref/random"),
                ("ref/random", "bob/b"),
                ("alice/a", "ref/random"),
                ("ref/random", "alice/a"),
            ],
        )

    def test_same_games_as_without_ranks(self) -> None:
        refs = [ref("ref/random"), ref("ref/greedy")]
        ranked = round_robin_pairs(self.CPUS, refs, {"dave/new": 1, "bob/b": 2})
        self.assertEqual(sorted(names(ranked)), sorted(names(round_robin_pairs(self.CPUS, refs))))

    def test_without_ranks_keeps_the_original_order(self) -> None:
        pairs = round_robin_pairs(self.CPUS, [])
        self.assertEqual(names(rank_order(pairs, {})), names(pairs))


class PreviousRanksTest(unittest.TestCase):
    def test_ranks_come_from_the_latest_round(self) -> None:
        from league.ranking import ranking
        from tests.helpers import round_robin_results

        older = make_round("d" * 40, "2026-11-30T00:00:00Z", round_robin_results(["old/x", "old/y"], []))
        latest_results = round_robin_results(["alice/a", "bob/b", "carol/c"], ["ref/random"])
        latest = make_round("c" * 40, "2026-12-01T00:00:00Z", latest_results)
        history = add_round(add_round(empty_history(), older), latest)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.json"
            path.write_text(json.dumps(history), encoding="utf-8")
            ranks = previous_ranks(path)
        self.assertEqual(ranks, {row["name"]: row["rank"] for row in ranking(latest_results)})
        self.assertEqual(set(ranks), {"alice/a", "bob/b", "carol/c"})  # 古い回の CPU と参考の相手は入らない

    def test_unreadable_history_gives_no_ranks_with_a_warning(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.json"
            path.write_text("{broken", encoding="utf-8")
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                ranks = previous_ranks(path)
        self.assertEqual(ranks, {})
        self.assertIn("警告: 前回の順位を読めない", err.getvalue())

    def test_missing_history_gives_no_ranks(self) -> None:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(previous_ranks(Path("/nonexistent/history.json")), {})


class PlayPairsTest(unittest.TestCase):
    def test_games_keep_the_order_of_pairs_when_played_at_once(self) -> None:
        # 同時に打たせても、終わった順ではなく組の順に並ぶ
        greedy = Contestant("alice/greedy", "hdl", REFERENCE_OPPONENTS["greedy"])
        random = Contestant("bob/random", "hdl", REFERENCE_OPPONENTS["random"])
        pairs = round_robin_pairs([greedy, random], []) * 2
        results = play_pairs(pairs, [greedy, random], [greedy, random], jobs=4)
        self.assertEqual([(g["black"], g["white"]) for g in results["games"]], names(pairs))

    def test_every_pair_plays_from_every_opening(self) -> None:
        greedy = Contestant("alice/greedy", "hdl", REFERENCE_OPPONENTS["greedy"])
        random = Contestant("bob/random", "hdl", REFERENCE_OPPONENTS["random"])
        pairs = round_robin_pairs([greedy, random], [])
        openings = [["f5", "d6"], ["f5", "f6", "e6", "f4"]]

        results = play_pairs(pairs, [greedy, random], [greedy, random], openings=openings)

        games = results["games"]
        self.assertEqual([(g["black"], g["white"]) for g in games], names(pairs) * 2)
        self.assertEqual([g["moves"][:2] for g in games[:2]], [openings[0]] * 2)
        self.assertEqual([g["moves"][:4] for g in games[2:]], [openings[1]] * 2)
        validate(results)  # 結果の形は、初期局面から打った局と同じ


if __name__ == "__main__":
    unittest.main()
