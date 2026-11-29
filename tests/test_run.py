"""league.run (総当たりの組み合わせ) の試験。"""

import unittest

from league.run import Contestant, round_robin_pairs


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

    def test_same_owner_does_not_play(self) -> None:
        pairs = names(round_robin_pairs([hdl("alice/a"), hdl("alice/b"), hdl("bob/c")], []))
        self.assertNotIn(("alice/a", "alice/b"), pairs)
        self.assertNotIn(("alice/b", "alice/a"), pairs)
        self.assertEqual(len(pairs), 4)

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

    def test_no_pair_is_played_twice(self) -> None:
        cpus = [hdl("alice/a"), hdl("bob/b"), hdl("carol/c")]
        pairs = names(round_robin_pairs(cpus, [ref("ref/random")]))
        self.assertEqual(len(pairs), len(set(pairs)))
        self.assertEqual(len(pairs), 3 * 2 + 3 * 2)


if __name__ == "__main__":
    unittest.main()
