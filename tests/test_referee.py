"""league.referee (審判) の試験。違反するプログラムを Python で作って打たせる。"""

import sys
import textwrap
import unittest

from league.opponents import REFERENCE_OPPONENTS
from league.referee import play_game


def program(body: str) -> list[str]:
    """標準入出力で話す小さなプログラムのコマンド。body は 1 行を受け取る関数 on_line の中身。"""
    source = textwrap.dedent(
        """
        import sys
        def send(text):
            sys.stdout.buffer.write(text)
            sys.stdout.flush()
        def on_line(line):
        {body}
        for raw in sys.stdin:
            on_line(raw.rstrip("\\r\\n"))
        """
    ).format(body=textwrap.indent(textwrap.dedent(body), "    "))
    return [sys.executable, "-c", source]


GREEDY = REFERENCE_OPPONENTS["greedy"]
RANDOM = REFERENCE_OPPONENTS["random"]


class RefereeTest(unittest.TestCase):
    def test_reference_opponents_finish_a_game(self) -> None:
        result = play_game(RANDOM, GREEDY, "ref/random", "ref/greedy")
        self.assertEqual(result.reason, "normal")
        self.assertEqual(result.black_discs + result.white_discs > 4, True)
        self.assertIn(result.winner, ("black", "white", "draw"))

    def test_same_programs_give_same_result(self) -> None:
        first = play_game(RANDOM, GREEDY)
        second = play_game(RANDOM, GREEDY)
        self.assertEqual(first, second)

    def test_illegal_move_loses(self) -> None:
        cheater = program('if line == "SB": send(b"MOa1\\r\\n")')
        result = play_game(cheater, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "illegal_move"))

    def test_pass_with_legal_moves_loses(self) -> None:
        passer = program('if line == "SB": send(b"PA\\r\\n")')
        result = play_game(passer, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "illegal_move"))

    def test_line_without_crlf_loses(self) -> None:
        sloppy = program('if line == "SB": send(b"MOf5\\n")')
        result = play_game(sloppy, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "bad_line"))

    def test_unknown_line_loses(self) -> None:
        chatty = program('if line == "SB": send(b"HELLO\\r\\n")')
        result = play_game(chatty, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "bad_line"))

    def test_status_lines_are_ignored(self) -> None:
        # ST・+ の行は読み流し、そのあとの手を使う
        talker = program('if line == "SB": send(b"ST thinking\\r\\n+SB\\r\\nMOf5\\r\\n")\nelse: sys.exit(0)')
        result = play_game(talker, GREEDY)
        self.assertEqual(result.moves[0], "f5")

    def test_silent_program_times_out(self) -> None:
        silent = program("pass")
        result = play_game(GREEDY, silent, move_timeout_s=1.0)
        self.assertEqual((result.winner, result.reason), ("black", "timeout"))

    def test_program_that_exits_loses(self) -> None:
        quitter = program("sys.exit(0)")
        result = play_game(quitter, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "no_response"))

    def test_resign_loses(self) -> None:
        resigner = program('if line == "SB": send(b"EN\\r\\n")')
        result = play_game(resigner, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "resign"))


if __name__ == "__main__":
    unittest.main()
