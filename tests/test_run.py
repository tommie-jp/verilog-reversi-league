"""league.run (総当たりの組み合わせ) の試験。"""

import unittest

from league.opponents import REFERENCE_OPPONENTS
from league.results import validate
from league.run import Contestant, challenge_pairs, play_pairs, round_robin_pairs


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
