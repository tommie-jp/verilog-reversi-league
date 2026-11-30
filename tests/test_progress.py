"""league.progress (対局の進み具合) の試験。"""

import tempfile
import unittest
from pathlib import Path

from league.opponents import REFERENCE_OPPONENTS
from league.progress import ProgressWriter, read_events, render, summarize
from league.run import Contestant, play_pairs, round_robin_pairs


def cpu(name: str, key: str) -> Contestant:
    return Contestant(name, "hdl", REFERENCE_OPPONENTS[key])


class ProgressTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name) / "progress.jsonl"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_games_not_started_yet_are_waiting(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b"), ("alice/b", "alice/a")])
        games = summarize(read_events(self.path))
        self.assertEqual([game.state for game in games], ["waiting", "waiting"])

    def test_a_move_makes_the_game_playing_and_keeps_the_latest_move(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b")])
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=7)
        writer.move(0, number=2, color="white", move="f6", black_discs=3, white_discs=3, depth=None)
        (game,) = summarize(read_events(self.path))
        self.assertEqual((game.state, game.number, game.move), ("playing", 2, "f6"))
        self.assertEqual((game.black_discs, game.white_discs), (3, 3))
        self.assertEqual(game.depths, {"black": 7, "white": None})

    def test_an_end_makes_the_game_finished(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b")])
        writer.end(0, winner="white", reason="normal", black_discs=20, white_discs=44)
        (game,) = summarize(read_events(self.path))
        self.assertEqual((game.state, game.winner, game.white_discs), ("finished", "white", 44))

    def test_a_half_written_last_line_is_ignored(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b")])
        with self.path.open("a", encoding="utf-8") as file:
            file.write('{"event": "mo')
        self.assertEqual(len(summarize(read_events(self.path))), 1)

    def test_render_shows_every_game(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b"), ("alice/b", "alice/a")])
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=7)
        text = render(summarize(read_events(self.path)))
        self.assertIn("| 1 | alice/a | alice/b | 対局中 | 1 | 4-1 | f5 | 7 | - | - |", text)
        self.assertIn("| 2 | alice/b | alice/a | 待ち |", text)

    def test_end_is_estimated_from_the_pace_so_far_and_the_empty_squares(self) -> None:
        # 100 秒目と 130 秒目に 1 手ずつ → 1 手 30 秒。空きは 64 - 6 = 58 升 → 130 + 30 * 58 秒目に終わる見込み
        times = iter([0.0, 100.0, 130.0])
        writer = ProgressWriter(self.path, clock=lambda: next(times))
        writer.pairs([("alice/a", "alice/b")])
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=None)
        writer.move(0, number=2, color="white", move="f6", black_discs=3, white_discs=3, depth=None)
        (game,) = summarize(read_events(self.path))
        self.assertEqual(game.estimated_end(), 130.0 + 30.0 * 58)
        text = render([game], now=130.0)
        self.assertIn("(あと 29 分)", text)
        self.assertIn("全部が終わる見込み:", text)

    def test_end_is_not_estimated_after_only_one_move_or_for_old_lines_without_time(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b")])
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=None)
        (game,) = summarize(read_events(self.path))
        self.assertIsNone(game.estimated_end())
        old_lines = [
            {"event": "pairs", "pairs": [["alice/a", "alice/b"]]},
            {"event": "move", "game": 0, "number": 5, "color": "black", "move": "f5",
             "black_discs": 5, "white_discs": 4, "depth": None},
        ]
        (old_game,) = summarize(old_lines)
        self.assertIsNone(old_game.estimated_end())
        self.assertNotIn("全部が終わる見込み", render([old_game]))

    def test_play_pairs_writes_every_move_and_the_end_of_every_game(self) -> None:
        greedy, random = cpu("alice/greedy", "greedy"), cpu("alice/random", "random")
        pairs = round_robin_pairs([greedy, random], [])
        results = play_pairs(pairs, [greedy, random], [greedy, random], jobs=2, progress=ProgressWriter(self.path))
        games = summarize(read_events(self.path))
        self.assertEqual([game.state for game in games], ["finished", "finished"])
        for game, record in zip(games, results["games"]):
            self.assertEqual((game.black, game.white), (record["black"], record["white"]))
            self.assertEqual(game.number, len(record["moves"]))
            self.assertEqual(game.winner, record["winner"])


if __name__ == "__main__":
    unittest.main()
