"""プロファイルの集計 (league/prof.py) の試験。"""

from __future__ import annotations

import unittest
from collections import Counter

from league.prof import Place, by_function, by_line, parse_addr2line, read_samples, report, table

ADDR2LINE_OUTPUT = """0x00000100
run_length
/work/fw/main.c:105
0x00000230
is_legal
/work/fw/main.c:124 (discriminator 2)
think_and_reply
/work/fw/main.c:150
0x00000004
_start
??:?
"""


class ReadSamplesTest(unittest.TestCase):
    def test_sums_clocks_of_the_same_value_across_games(self) -> None:
        samples = read_samples("100 5\n230 2\n100 3\n")

        self.assertEqual(samples, Counter({0x100: 8, 0x230: 2}))

    def test_rejects_lines_that_are_not_value_and_clocks(self) -> None:
        for text in ("100\n", "xyz 1\n", "100 abc\n", "100 1 2\n", "100 -1\n", "100000000 1\n"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                read_samples(text)


class ParseAddr2lineTest(unittest.TestCase):
    def test_takes_the_innermost_function_of_inlined_code(self) -> None:
        places = parse_addr2line(ADDR2LINE_OUTPUT)

        self.assertEqual(places[0x230], Place("is_legal", "main.c:124"))

    def test_keeps_unknown_line_as_unknown(self) -> None:
        places = parse_addr2line(ADDR2LINE_OUTPUT)

        self.assertEqual(places[0x100], Place("run_length", "main.c:105"))
        self.assertEqual(places[0x4], Place("_start", "??"))


class TotalsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.places = parse_addr2line(ADDR2LINE_OUTPUT)

    def test_groups_clocks_by_function(self) -> None:
        samples = Counter({0x100: 6, 0x230: 3, 0x4: 1, 0x999: 2})

        totals = by_function(samples, self.places)

        self.assertEqual(totals, Counter({"run_length": 6, "is_legal": 3, "_start": 1, "??": 2}))

    def test_shows_address_when_line_is_unknown(self) -> None:
        totals = by_line(Counter({0x100: 6, 0x4: 1}), self.places)

        self.assertEqual(totals, Counter({"main.c:105 (run_length)": 6, "0x4 (_start)": 1}))


class ReportTest(unittest.TestCase):
    def test_table_sorts_by_clocks_and_folds_the_rest(self) -> None:
        text = table("表", Counter({"a": 1, "b": 6, "c": 3}), "名前", top=2)

        rows = [line.split() for line in text.splitlines()[2:]]
        self.assertEqual(rows, [["60.0", "6", "b"], ["30.0", "3", "c"], ["10.0", "1", "(ほか", "1", "行)"]])

    def test_report_without_elf_lists_values(self) -> None:
        text = report(Counter({1: 27, 3: 27}), None, top=15)

        self.assertIn("考える時間の合計: 54 クロック (2 µs)", text)
        self.assertIn("0x1 (1)", text)

    def test_report_says_so_when_nothing_was_recorded(self) -> None:
        self.assertEqual(report(Counter(), None, top=15), "考える時間の記録がありません")


if __name__ == "__main__":
    unittest.main()
