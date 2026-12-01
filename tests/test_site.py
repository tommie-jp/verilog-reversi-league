"""league.site (成績と履歴のページ) の試験。"""

import contextlib
import copy
import io
import json
import tempfile
import unittest
from pathlib import Path

from league.history import add_round, empty_history, make_round
from league.site import main as site_main
from league.site import (
    format_date,
    format_time,
    head_to_head,
    ranking,
    render_index,
    render_round,
    round_page_name,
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

    def test_index_lists_the_past_rounds_with_links_to_their_pages(self) -> None:
        newer = make_round("d" * 40, "2026-12-01T09:30:15Z", RESULTS)
        page = render_index(add_round(history(), newer), REPO)
        self.assertIn("d" * 7, page)  # 最新の回
        past = page[page.index('<h2 id="past">過去の回</h2>') :]
        self.assertIn("c" * 7, past)
        self.assertIn('<a href="round-20261130120000-ccccccc.html">', past)
        self.assertNotIn("d" * 7, past)

    def test_index_has_no_past_section_with_only_one_round(self) -> None:
        self.assertNotIn("過去の回", render_index(history(), REPO))

    def test_round_page_name_has_the_date_and_the_short_commit(self) -> None:
        self.assertEqual(round_page_name(make_round(SHA, DATE, RESULTS)), "round-20261130120000-ccccccc.html")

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
        page = render_round(make_round(SHA, DATE, results), REPO)
        self.assertIn("棋譜", page)
        self.assertIn('<li class="b" data-ply="1">', page)
        self.assertIn('<li class="w" data-ply="2">', page)
        moves = " ".join(results["games"][0]["moves"])
        self.assertIn(f'<div class="replay" data-moves="{moves}">', page)
        self.assertIn('<script src="replay.js" defer></script>', page)
        self.assertIn("パス", page)

    def test_time_is_shown_in_a_unit_that_fits(self) -> None:
        cases = {
            0: "0 µs",
            516: "516 µs",
            999: "999 µs",
            1000: "1.00 ms",
            1079: "1.08 ms",
            12345: "12.3 ms",
            123456: "123 ms",
            999999: "1.00 s",
            1_000_000: "1.00 s",
            59_999_999: "60.0 s",
            None: "—",
        }
        for time_us, text in cases.items():
            with self.subTest(time_us=time_us):
                self.assertEqual(format_time(time_us), text)

    def timed_page(self) -> str:
        """黒は時間のある CPU、白は時間を測らない参考の相手、の 1 局だけの回。"""
        from tests.helpers import first_legal_game

        results = copy.deepcopy(RESULTS)
        results["version"] = 3
        played = first_legal_game("alice/a", "ref/random", stop_after=4, reason="timeout")
        played["times_us"] = [516, None, 1500, None]
        results["games"] = [played]
        return render_round(make_round(SHA, DATE, results), REPO)

    def test_each_move_shows_its_time(self) -> None:
        page = self.timed_page()
        self.assertIn('<span class="t">516 µs</span>', page)
        self.assertIn('<span class="t">1.50 ms</span>', page)
        self.assertIn('<span class="t">—</span>', page)
        self.assertIn('<ol class="has-times">', page)

    def test_record_shows_total_and_longest_time_of_each_side(self) -> None:
        page = self.timed_page()
        self.assertIn('<p class="kifu-times">時間: <span>黒 合計 2.02 ms・最長 1.50 ms</span> / <span>白 —</span></p>', page)

    def depth_page(self) -> str:
        """黒は深さを知らせる CPU、白は知らせない参考の相手、の 1 局だけの回 (version 4)。"""
        from tests.helpers import first_legal_game

        results = copy.deepcopy(RESULTS)
        results["version"] = 4
        played = first_legal_game("alice/a", "ref/random", stop_after=4, reason="timeout")
        played["times_us"] = [516, None, 1500, None]
        played["depths"] = [10, None, 4, None]
        results["games"] = [played]
        return render_round(make_round(SHA, DATE, results), REPO)

    def test_each_move_shows_its_depth(self) -> None:
        page = self.depth_page()
        self.assertIn('<span class="d">10 手</span><span class="t">516 µs</span>', page)
        self.assertIn('<span class="d">4 手</span><span class="t">1.50 ms</span>', page)
        self.assertIn('<ol class="has-times has-depths">', page)
        self.assertIn("CPU が知らせた読みの深さ", page)

    def test_record_shows_deepest_and_shallowest_depth_of_each_side(self) -> None:
        page = self.depth_page()
        self.assertIn('<p class="kifu-times">読み: <span>黒 最深 10 手・最浅 4 手</span> / <span>白 —</span></p>', page)

    def test_record_without_any_depth_shows_no_depths(self) -> None:
        page = self.timed_page()
        self.assertNotIn('class="d"', page)
        self.assertNotIn("読み:", page)

    def test_version_2_record_shows_no_times(self) -> None:
        from tests.helpers import first_legal_game

        results = copy.deepcopy(RESULTS)
        results["version"] = 2
        results["games"] = [first_legal_game(g["black"], g["white"]) for g in RESULTS["games"]]
        page = render_round(make_round(SHA, DATE, results), REPO)
        self.assertNotIn('class="t"', page)
        self.assertNotIn("kifu-times", page)
        self.assertIn("<ol>", page)

    def test_version_1_games_have_no_record(self) -> None:
        self.assertIn("棋譜を記録していない", render_round(history()["rounds"][0], REPO))

    def test_preview_makes_the_pages_without_checking_that_results_are_a_round_robin(self) -> None:
        # 手元の対戦の結果は main の entries/ どおりの総当たりではない。それでもページにする
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "results.json"
            path.write_text(json.dumps(RESULTS), encoding="utf-8")
            out = Path(tmp) / "site"
            code = site_main(["preview", "--results", str(path), "--out", str(out)])
            self.assertEqual(code, 0)
            text = (out / "index.html").read_text(encoding="utf-8")
        self.assertIn("alice/a", text)
        self.assertIn("順位表", text)

    @staticmethod
    def with_moves() -> dict:
        from tests.helpers import first_legal_game

        results = copy.deepcopy(RESULTS)
        results["version"] = 2
        results["games"] = [first_legal_game(g["black"], g["white"]) for g in RESULTS["games"]]
        return results

    def test_replay_links_go_to_the_round_and_each_game(self) -> None:
        page = render_index(add_round(empty_history(), make_round(SHA, DATE, self.with_moves())), REPO, replay=True)
        self.assertIn(f'href="live/replay.html?round={SHA[:7]}"', page)
        self.assertIn(f'href="live/replay.html?round={SHA[:7]}&amp;game=1"', page)
        self.assertIn("<th>再生</th>", page)

    def test_history_has_replay_links_only_for_rounds_with_moves(self) -> None:
        # 棋譜を記録していない古い回 (version 1) は再生できないので、リンクを付けない
        newer = add_round(empty_history(), make_round(SHA, DATE, self.with_moves()))
        older = make_round("d" * 40, "2026-11-29T00:00:00Z", RESULTS)
        rounds = add_round(newer, older)
        pages = render_index(rounds, REPO, replay=True) + "".join(
            render_round(item, REPO, replay=True) for item in rounds["rounds"]
        )
        self.assertIn(f"live/replay.html?round={SHA[:7]}&amp;game=1", pages)
        self.assertNotIn("live/replay.html?round=ddddddd", pages)

    def test_no_replay_links_unless_asked(self) -> None:
        # 手元の preview には再生のページが無いので、リンクを付けない
        results = self.with_moves()
        one = add_round(empty_history(), make_round(SHA, DATE, results))
        self.assertNotIn("live/replay.html", render_index(one, REPO))
        self.assertNotIn("live/replay.html", render_round(one["rounds"][0], REPO))

    def test_matrix_cells_link_to_the_kifu_of_the_first_game_of_the_pair(self) -> None:
        import re

        results = self.with_moves()
        page = render_index(add_round(empty_history(), make_round(SHA, DATE, results)), REPO)
        matrix = page[page.index("<h2>対戦表</h2>") : page.index("<h2>対局の一覧</h2>")]
        targets = re.findall(r'href="#kifu-([0-9]+)"', matrix)
        self.assertTrue(targets)
        games = results["games"]
        for number in map(int, targets):
            game = games[number - 1]
            first = next(
                i for i, g in enumerate(games, start=1) if {g["black"], g["white"]} == {game["black"], game["white"]}
            )
            self.assertEqual(number, first)  # 組の最初の局へ飛ぶ
            self.assertIn(f'id="kifu-{number}"', page)

    def test_both_games_of_a_pair_share_the_pair_mark(self) -> None:
        import re

        results = self.with_moves()
        page = render_index(add_round(empty_history(), make_round(SHA, DATE, results)), REPO)
        marks = dict(re.findall(r'id="kifu-([0-9]+)" data-pair="([0-9]+)"', page))
        self.assertEqual(len(marks), len(results["games"]))  # どの局の棋譜にも id がある
        by_pair: dict[str, set] = {}
        for number, pair in marks.items():
            game = results["games"][int(number) - 1]
            by_pair.setdefault(pair, set()).add(frozenset((game["black"], game["white"])))
        for couples in by_pair.values():
            self.assertEqual(len(couples), 1)  # 同じ印の局は同じ組

    def test_no_kifu_links_for_rounds_without_moves(self) -> None:
        self.assertNotIn('href="#kifu-', render_index(history(), REPO))  # version 1 は棋譜が無い

    def test_round_page_links_the_matrix_to_its_own_kifu(self) -> None:
        page = render_round(make_round(SHA, DATE, self.with_moves()), REPO)
        self.assertIn('href="#kifu-1"', page)
        self.assertIn('id="kifu-1"', page)

    def test_matrix_uses_numbers_with_a_legend_of_names(self) -> None:
        page = render_index(history(), REPO)
        matrix = page[page.index("<h2>対戦表</h2>") : page.index("<h2>対局の一覧</h2>")]
        legend = matrix[matrix.index('<ul class="matrix-legend">') : matrix.index("</ul>")]
        table_html = matrix[matrix.index("<table") :]
        top = ranking(RESULTS)[0]["name"]
        self.assertIn(f'<span class="legend-number">#1</span> <a href="https://github.com/{REPO}/tree/main/entries/{top}">', legend)
        self.assertIn("ref/random", legend)
        self.assertIn(f'<span title="{top}">#1</span>', table_html)
        self.assertNotIn(f">{top}<", table_html)  # 表の中には名前を書かない

    def rebuild(self, tmp: str, *extra: str) -> tuple[int, Path]:
        previous = Path(tmp) / "previous.json"
        previous.write_text(json.dumps(history()), encoding="utf-8")
        out = Path(tmp) / "site"
        code = site_main(["rebuild", "--previous", str(previous), "--repo", REPO, "--out", str(out), *extra])
        return code, out

    def test_rebuild_keeps_the_history_and_points_the_live_page_at_the_tunnel(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            url = "https://some-nice-words.trycloudflare.com"
            code, out = self.rebuild(tmp, "--live-url", url, "--live-run", "123")
            self.assertEqual(code, 0)
            self.assertEqual(json.loads((out / "history.json").read_text(encoding="utf-8")), history())
            self.assertEqual(json.loads((out / "live" / "current.json").read_text(encoding="utf-8")), {"url": url, "run": 123})
            self.assertIn('<a href="live/replay.html">盤で見る</a>', (out / "index.html").read_text(encoding="utf-8"))

    def test_rebuild_without_a_live_url_says_no_game_is_running(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            code, out = self.rebuild(tmp)
            self.assertEqual(code, 0)
            self.assertEqual(json.loads((out / "live" / "current.json").read_text(encoding="utf-8")), {"url": None, "run": None})

    def test_rebuild_refuses_a_url_that_is_not_a_quick_tunnel(self) -> None:
        bad = [
            "https://evil.example",
            "http://some-words.trycloudflare.com",
            "https://some-words.trycloudflare.com/x",
            "https://some-words.trycloudflare.com.evil.example",
            "https://a.b.trycloudflare.com",
        ]
        for url in bad:
            with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stderr(io.StringIO()):
                code, out = self.rebuild(tmp, "--live-url", url, "--live-run", "1")
                self.assertEqual(code, 1, url)
                self.assertFalse((out / "live" / "current.json").exists(), url)

    def test_preview_has_no_live_link_and_no_current_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "results.json"
            path.write_text(json.dumps(RESULTS), encoding="utf-8")
            out = Path(tmp) / "site"
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(site_main(["preview", "--results", str(path), "--out", str(out)]), 0)
            self.assertNotIn("live/replay.html", (out / "index.html").read_text(encoding="utf-8"))
            self.assertFalse((out / "live").exists())

    def test_pages_header_has_the_qr_button_and_the_same_links_as_the_live_pages(self) -> None:
        for page in (render_index(history(), REPO, replay=True), render_round(history()["rounds"][0], REPO, replay=True)):
            self.assertIn('id="qr-open"', page)
            self.assertIn('<dialog class="qr-dialog" id="qr-dialog"', page)
            self.assertIn('<script type="module" src="live/assets/site-header.js"></script>', page)
            nav = page[page.index('<nav aria-label="ページの一覧">') : page.index("</nav>")]
            labels = ["成績", "盤で見る", "参加の手順", "RUP (プロトコル)", "GitHub"]
            positions = [nav.index(f">{label}</a>") for label in labels]
            self.assertEqual(positions, sorted(positions))  # 盤のページと同じ並び
            self.assertNotIn("履歴", nav)
            self.assertIn(f'<a href="https://github.com/{REPO}" target="_blank" rel="noopener noreferrer">GitHub</a>', nav)
            self.assertIn('href="https://github.com/tommie-jp/reversi-uart-protocol"', nav)

    def test_current_page_is_marked_in_the_nav(self) -> None:
        self.assertIn('<a href="index.html" aria-current=page>成績</a>', render_index(history(), REPO, replay=True))
        self.assertNotIn("aria-current", render_round(history()["rounds"][0], REPO, replay=True))

    def test_preview_has_no_qr_and_no_links_to_the_live_pages(self) -> None:
        # 手元の preview には live/ が無いので、QR と再生・ライブのリンクを出さない
        page = render_index(history(), REPO)
        self.assertNotIn('id="qr-open"', page)
        self.assertNotIn("site-header.js", page)
        self.assertNotIn("live/replay.html", page)
        self.assertIn(">GitHub</a>", page)  # リポジトリの外のリンクは出す

    def test_write_site_makes_all_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "site"
            write_site(history(), REPO, out)
            for name in ("index.html", "history.html", "history.json", "style.css", "replay.js", ".nojekyll"):
                self.assertTrue((out / name).is_file(), name)

    def test_write_site_makes_a_page_for_each_past_round_and_moves_the_history_page(self) -> None:
        newer = make_round("d" * 40, "2026-12-01T00:00:00Z", RESULTS)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "site"
            write_site(add_round(history(), newer), REPO, out)
            self.assertTrue((out / "round-20261130120000-ccccccc.html").is_file())
            self.assertFalse((out / "round-20261201000000-ddddddd.html").exists())  # 最新の回は成績のページ
            self.assertIn('url=index.html#past', (out / "history.html").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
