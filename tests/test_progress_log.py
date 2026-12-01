"""league.progress_log (進み具合の表をログに出す) の試験。"""

import io
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

from league.progress import ProgressWriter
from league.progress_log import ProgressLog, format_report

# 2026-12-01 13:00:00 UTC (22:00 JST)
NOW = 1_796_130_000.0
TABLE = "2 局のうち、終わり 0・対局中 1・待ち 1\n\n| 局 | 黒 | 白 |\n"


class FormatReportTest(unittest.TestCase):
    def test_plain_report_has_a_time_line_and_the_table(self) -> None:
        text = format_report(TABLE, NOW, github=False)
        self.assertEqual(text, "\n-- 22:00 JST\n" + TABLE)

    def test_github_report_is_a_group_titled_with_the_first_line(self) -> None:
        text = format_report(TABLE, NOW, github=True, token="abc123")
        lines = text.splitlines()
        self.assertEqual(lines[0], "::group::進み具合 22:00 JST — 2 局のうち、終わり 0・対局中 1・待ち 1")
        self.assertEqual(lines[-1], "::endgroup::")

    def test_github_report_stops_workflow_commands_around_the_table(self) -> None:
        # CPU の名前に ::error:: などを入れられても、表の中ではワークフローコマンドとして読まれない
        table = "1 局のうち、終わり 0・対局中 1・待ち 0\n\n::error::x\n| 1 | ::error::x | bob |\n"
        text = format_report(table, NOW, github=True, token="abc123")
        start = text.index("::stop-commands::abc123\n")
        end = text.index("::abc123::\n")
        self.assertLess(start, text.index("\n::error::x\n"))
        self.assertLess(text.rindex("::error::x"), end)
        self.assertNotIn("::error::", text[:start])

    def test_github_report_needs_a_token(self) -> None:
        with self.assertRaises(ValueError):
            format_report(TABLE, NOW, github=True)


class ProgressLogTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name) / "progress.jsonl"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def write_one_move(self) -> None:
        writer = ProgressWriter(self.path, clock=lambda: NOW, think_seconds=1, limit_seconds=60)
        writer.pairs([("alice/a", "bob/b"), ("bob/b", "alice/a")])
        writer.start(0)
        writer.move(0, number=1, color="black", move="f5", black_discs=4, white_discs=1, depth=3, time_us=900_000)

    def test_report_shows_the_table_of_the_progress_file(self) -> None:
        self.write_one_move()
        out = io.StringIO()
        ProgressLog(self.path, 60, stream=out, clock=lambda: NOW).report()
        text = out.getvalue()
        self.assertIn("-- 22:00 JST", text)
        self.assertIn("2 局のうち、終わり 0・対局中 1・待ち 1", text)
        self.assertIn("1 手の持ち時間: 1 秒", text)
        self.assertIn("alice/a", text)

    def test_report_writes_nothing_before_the_file_exists(self) -> None:
        out = io.StringIO()
        ProgressLog(self.path, 60, stream=out).report()
        self.assertEqual(out.getvalue(), "")

    def test_github_report_uses_a_new_token_each_time(self) -> None:
        self.write_one_move()
        out = io.StringIO()
        log = ProgressLog(self.path, 60, stream=out, github=True, clock=lambda: NOW)
        log.report()
        log.report()
        tokens = [line.removeprefix("::stop-commands::") for line in out.getvalue().splitlines() if line.startswith("::stop-commands::")]
        self.assertEqual(len(tokens), 2)
        self.assertNotEqual(tokens[0], tokens[1])

    def test_reports_every_interval_and_once_more_when_stopped(self) -> None:
        self.write_one_move()
        reported = threading.Event()

        class Stream(io.StringIO):
            def flush(self) -> None:
                reported.set()

        stream = Stream()
        log = ProgressLog(self.path, 0.01, stream=stream, clock=lambda: NOW)
        log.start()
        self.assertTrue(reported.wait(5), "間隔ごとの表が出ない")
        log.stop()
        count = stream.getvalue().count("-- 22:00 JST")
        self.assertGreaterEqual(count, 2)  # 間隔ごとの 1 回以上と、止めたときの 1 回

    def test_interval_must_be_positive(self) -> None:
        with self.assertRaises(ValueError):
            ProgressLog(self.path, 0)


class RunReportSecondsTest(unittest.TestCase):
    def test_report_seconds_must_be_positive(self) -> None:
        completed = subprocess.run(
            [sys.executable, "-m", "league.run", "--challenger", "a/b", "--report-seconds", "0"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(completed.returncode, 0)
        self.assertIn("--report-seconds には 0 より大きい秒数", completed.stderr)


if __name__ == "__main__":
    unittest.main()
