"""league.site (成績と履歴のページ) の試験。"""

import copy
import tempfile
import unittest
from pathlib import Path

from league.history import add_round, empty_history, make_round
from league.site import (
    format_date,
    head_to_head,
    ranking,
    render_history,
    render_index,
    render_summary,
    write_site,
)

REPO = "alice/league"
SHA = "c" * 40
DATE = "2026-11-30T12:00:00Z"


def game(black: str, white: str, winner: str, b: int, w: int, reason: str = "normal", detail: str = "") -> dict:
    return {
        "black": black,
        "white": white,
        "winner": winner,
        "reason": reason,
        "detail": detail,
        "black_discs": b,
        "white_discs": w,
        "plies": 60,
    }


RESULTS = {
    "version": 1,
    "challengers": ["alice/a", "bob/b"],
    "players": {"alice/a": "hdl", "bob/b": "hdl", "ref/random": "reference"},
    "games": [
        game("alice/a", "bob/b", "black", 40, 24),
        game("bob/b", "alice/a", "draw", 32, 32),
        game("alice/a", "ref/random", "black", 50, 14),
        game("ref/random", "alice/a", "white", 10, 54),
        game("bob/b", "ref/random", "white", 20, 44),
        game("ref/random", "bob/b", "black", 3, 2, "timeout", "bob/b が答えない"),
    ],
}


def history() -> dict:
    return add_round(empty_history(), make_round(SHA, DATE, RESULTS))


class RankingTest(unittest.TestCase):
    def test_cpus_are_ranked_by_points_then_disc_difference(self) -> None:
        rows = ranking(RESULTS)
        self.assertEqual([row["name"] for row in rows], ["alice/a", "bob/b"])
        top = rows[0]
        self.assertEqual((top["rank"], top["wins"], top["losses"], top["draws"]), (1, 3, 0, 1))
        self.assertEqual(top["points"], 3.5)

    def test_references_are_not_ranked(self) -> None:
        self.assertNotIn("ref/random", [row["name"] for row in ranking(RESULTS)])

    def test_ties_share_a_rank(self) -> None:
        results = copy.deepcopy(RESULTS)
        results["games"] = [game("alice/a", "bob/b", "black", 33, 31), game("bob/b", "alice/a", "black", 33, 31)]
        self.assertEqual([row["rank"] for row in ranking(results)], [1, 1])

    def test_head_to_head_is_from_the_row_players_side(self) -> None:
        table = head_to_head(RESULTS)
        self.assertEqual(table[("alice/a", "bob/b")], {"wins": 1, "losses": 0, "draws": 1})
        self.assertEqual(table[("bob/b", "alice/a")], {"wins": 0, "losses": 1, "draws": 1})
        self.assertEqual(table[("bob/b", "ref/random")], {"wins": 0, "losses": 2, "draws": 0})
        self.assertEqual(table[("ref/random", "bob/b")], {"wins": 2, "losses": 0, "draws": 0})


class RenderTest(unittest.TestCase):
    def test_date_is_shown_in_japan_time(self) -> None:
        self.assertEqual(format_date("2026-11-30T15:30:00Z"), "2026-12-01 00:30 (JST)")

    def test_index_shows_standings_and_games(self) -> None:
        page = render_index(history(), REPO)
        self.assertIn("<title>", page)
        self.assertIn("alice/a", page)
        self.assertIn("3.5", page)
        self.assertIn("時間切れ", page)
        self.assertIn(f"https://github.com/{REPO}/commit/{SHA}", page)

    def test_untrusted_text_is_escaped(self) -> None:
        results = copy.deepcopy(RESULTS)
        results["games"][5]["detail"] = "<script>alert(1)</script>"
        page = render_index(add_round(empty_history(), make_round(SHA, DATE, results)), REPO)
        self.assertNotIn("<script>alert", page)
        self.assertIn("&lt;script&gt;", page)

    def test_history_lists_every_round(self) -> None:
        older = make_round("d" * 40, "2026-11-29T00:00:00Z", RESULTS)
        page = render_history(add_round(history(), older), REPO)
        self.assertIn("c" * 7, page)
        self.assertIn("d" * 7, page)

    def test_empty_history_still_renders(self) -> None:
        self.assertIn("まだ", render_index(empty_history(), REPO))

    def test_summary_is_a_markdown_standings_table(self) -> None:
        text = render_summary(history()["rounds"][0], REPO)
        self.assertIn("| 1 | alice/a | 4 | 3 | 0 | 1 | 3.5 | 87.5% | +96 |", text)
        self.assertIn("ref/random", text)
        self.assertIn("https://alice.github.io/league/", text)
        self.assertIn("`ccccccc`", text)

    def test_summary_escapes_markdown(self) -> None:
        results = copy.deepcopy(RESULTS)
        results["players"]["alice/a_x"] = results["players"].pop("alice/a")
        results["challengers"][0] = "alice/a_x"
        for g in results["games"]:
            for color in ("black", "white"):
                if g[color] == "alice/a":
                    g[color] = "alice/a_x"
        self.assertIn("alice/a\\_x", render_summary(make_round(SHA, DATE, results), REPO))

    def test_history_shows_the_record_of_moves(self) -> None:
        from tests.helpers import first_legal_game

        results = copy.deepcopy(RESULTS)
        results["version"] = 2
        results["games"] = [first_legal_game(g["black"], g["white"]) for g in RESULTS["games"]]
        results["games"][0]["moves"][-1] = "pass"
        page = render_history(add_round(empty_history(), make_round(SHA, DATE, results)), REPO)
        self.assertIn("棋譜", page)
        self.assertIn('<li class="b" data-ply="1">', page)
        self.assertIn('<li class="w" data-ply="2">', page)
        moves = " ".join(results["games"][0]["moves"])
        self.assertIn(f'<div class="replay" data-moves="{moves}">', page)
        self.assertIn('<script src="replay.js" defer></script>', page)
        self.assertIn("パス", page)

    def test_version_1_games_have_no_record(self) -> None:
        self.assertIn("棋譜を記録していない", render_history(history(), REPO))

    def test_write_site_makes_all_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "site"
            write_site(history(), REPO, out)
            for name in ("index.html", "history.html", "history.json", "style.css", "replay.js", ".nojekyll"):
                self.assertTrue((out / name).is_file(), name)


if __name__ == "__main__":
    unittest.main()
