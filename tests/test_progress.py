"""league.progress (対局の進み具合) の試験。"""

import tempfile
import unittest
from pathlib import Path

from league.opponents import REFERENCE_OPPONENTS
from league.progress import ProgressWriter, Settings, read_events, render, settings_of, summarize, think_time_label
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
        # 100 秒目と 130 秒目に 1 手ずつ → 1 手 30 秒。空きは 64 - 6 = 58 升 → 130 + 30 * 58 秒目に推定終了時刻
        times = iter([0.0, 100.0, 130.0])
        writer = ProgressWriter(self.path, clock=lambda: next(times))
        writer.pairs([("alice/a", "alice/b")])
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=None)
        writer.move(0, number=2, color="white", move="f6", black_discs=3, white_discs=3, depth=None)
        (game,) = summarize(read_events(self.path))
        self.assertEqual(game.estimated_end(), 130.0 + 30.0 * 58)
        text = render([game], now=130.0)
        self.assertIn("(あと 29 分)", text)
        self.assertIn("全局の推定終了時刻:", text)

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
        self.assertNotIn("全局の推定終了時刻", render([old_game]))

    def test_end_is_estimated_from_the_first_move_when_the_start_is_known(self) -> None:
        # 100 秒目に始まり、130 秒目に 1 手 → 1 手 30 秒。空きは 64 - 5 = 59 升
        times = iter([0.0, 100.0, 130.0])
        writer = ProgressWriter(self.path, clock=lambda: next(times))
        writer.pairs([("alice/a", "alice/b")])
        writer.start(0)
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=None)
        (game,) = summarize(read_events(self.path))
        self.assertEqual(game.estimated_end(), 130.0 + 30.0 * 59)

    def test_a_started_game_is_playing_before_its_first_move(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b")])
        writer.start(0)
        (game,) = summarize(read_events(self.path))
        self.assertEqual(game.state, "playing")
        self.assertIsNone(game.estimated_end())

    def test_think_time_is_written_with_the_pairs_and_shown(self) -> None:
        writer = ProgressWriter(self.path, think_seconds=60, limit_seconds=90)
        writer.pairs([("alice/a", "alice/b")])
        events = read_events(self.path)
        self.assertEqual(settings_of(events), Settings(60.0, 90.0))
        self.assertIn("1 手の持ち時間: 60 秒 (90 秒を超えると時間切れ)", render(summarize(events), settings=settings_of(events)))

    def test_think_time_left_to_the_cpu_and_old_files_without_it(self) -> None:
        self.assertEqual(think_time_label(Settings(None, 60.0)), "CPU の設定のまま (60 秒を超えると時間切れ)")
        self.assertIsNone(think_time_label(Settings()))
        self.assertEqual(settings_of([{"event": "pairs", "pairs": []}]), Settings())

    def test_time_us_of_each_move_is_written(self) -> None:
        writer = ProgressWriter(self.path)
        writer.pairs([("alice/a", "alice/b")])
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=None, time_us=1500)
        self.assertEqual(read_events(self.path)[-1]["time_us"], 1500)

    def test_a_finished_game_shows_how_long_it_took(self) -> None:
        times = iter([0.0, 100.0, 130.0, 233.0])
        writer = ProgressWriter(self.path, clock=lambda: next(times))
        writer.pairs([("alice/a", "alice/b")])
        writer.start(0)
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=None)
        writer.end(0, winner="black", reason="normal", black_discs=40, white_discs=24)
        (game,) = summarize(read_events(self.path))
        self.assertEqual(game.duration(), 133.0)
        text = render([game], now=300.0)
        self.assertIn("対戦時間 2 分 13 秒", text)
        self.assertIn("全局の対戦時間: 2 分 13 秒", text)

    def test_end_is_shown_in_seconds_when_less_than_a_minute_is_left(self) -> None:
        from league.progress import end_label

        self.assertIn("(あと 3 分)", end_label(1000.0 + 180, now=1000.0))
        self.assertIn("(あと 42 秒)", end_label(1000.0 + 42, now=1000.0))
        self.assertIn("(あと 0 秒)", end_label(990.0, now=1000.0))
        # 秒は切り捨てる (59.6 秒は「あと 59 秒」。「あと 60 秒」とは出さない)
        self.assertIn("(あと 59 秒)", end_label(1059.6, now=1000.0))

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
