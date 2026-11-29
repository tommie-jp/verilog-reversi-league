"""league.vcheck (禁止の書き方の検査) の試験。"""

import unittest

from league.vcheck import check_source


def problems(source: str, defined: set[str] | None = None) -> list[str]:
    return [finding.text for finding in check_source("x.v", source, defined)]


class VcheckTest(unittest.TestCase):
    def test_plain_verilog_passes(self) -> None:
        source = "`default_nettype none\nmodule m(input wire a);\n  localparam W = $clog2(8);\nendmodule\n"
        self.assertEqual(problems(source), [])

    def test_forbidden_system_tasks(self) -> None:
        for task in ("$system", "$fopen", "$fwrite", "$c", "$readmemh", "$dumpfile"):
            with self.subTest(task=task):
                self.assertEqual(problems(f'initial {task}("x");\n'), [f"{task} は使えません"])

    def test_include_and_dpi(self) -> None:
        self.assertEqual(problems('`include "a.v"\n'), ["`include は使えません"])
        self.assertEqual(problems('import "DPI-C" function int f();\n'), ["DPI は使えません"])

    def test_comments_are_ignored(self) -> None:
        self.assertEqual(problems("// $system\n/* `include\n $fopen */\n"), [])

    def test_line_numbers_survive_block_comments(self) -> None:
        findings = check_source("x.v", "/*\n\n*/\n$system;\n")
        self.assertEqual(findings[0].line, 4)

    def test_own_macros_are_allowed(self) -> None:
        self.assertEqual(problems("`define W 8\nwire [`W-1:0] a;\n"), [])
        self.assertEqual(problems("wire [`W-1:0] a;\n", defined={"W"}), [])
        self.assertEqual(problems("wire [`W-1:0] a;\n"), ["`W は使えません"])

    def test_reserved_names_cannot_be_redefined(self) -> None:
        self.assertEqual(problems('`define include x\n`include "a.v"\n'), ["`include は使えません"])
        self.assertEqual(problems("`define systemc_header x\n`systemc_header\n"), ["`systemc_header は使えません"])


if __name__ == "__main__":
    unittest.main()
