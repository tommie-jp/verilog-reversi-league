"""league.rup_player (参考の相手の共通部分) の試験。RUP の決まりどおりに答えるか。"""

import io
import unittest

from league.board import Board
from league.rup_player import Player


def lowest(board: Board, color: str, moves: list[int]) -> int:
    return moves[0]


class RupPlayerTest(unittest.TestCase):
    def replies(self, *raw_lines: bytes) -> list[str]:
        out = io.StringIO()
        player = Player("test", lowest, out)
        for raw in raw_lines:
            player.handle_raw(raw)
        return out.getvalue().split("\r\n")[:-1]

    def test_queries_are_answered(self) -> None:
        replies = self.replies(b"PI\r\n", b"VE\r\n", b"CA\r\n")

        self.assertEqual(replies, ["+PI", "+VE02test", "+CA PI VE CA SB SW MO PA EB EW ED"])

    def test_line_ending_other_than_crlf_is_rejected(self) -> None:
        for raw in (b"PI\n", b"PI\rVE\r\n", b"PI"):
            with self.subTest(raw=raw):
                self.assertEqual(self.replies(raw), ["-00"])

    def test_empty_line_is_ignored(self) -> None:
        self.assertEqual(self.replies(b"\r\n"), [])

    def test_unknown_and_lowercase_commands_are_rejected(self) -> None:
        self.assertEqual(self.replies(b"AA\r\n", b"pi\r\n", b"MOD3\r\n"), ["-00", "-00", "-00"])

    def test_black_moves_first(self) -> None:
        self.assertEqual(self.replies(b"SB\r\n"), ["MOd3"])

    def test_white_answers_a_move(self) -> None:
        self.assertEqual(self.replies(b"SW\r\n", b"MOd3\r\n"), ["MOc3"])

    def test_move_and_pass_before_start_are_dropped(self) -> None:
        self.assertEqual(self.replies(b"MOd3\r\n", b"PA\r\n"), [])

    def test_move_after_end_is_dropped(self) -> None:
        for end in (b"EB\r\n", b"EW\r\n", b"ED\r\n"):
            with self.subTest(end=end):
                self.assertEqual(self.replies(b"SW\r\n", end, b"MOd3\r\n", b"PA\r\n"), [])

    def test_board_line_is_ignored(self) -> None:
        self.assertEqual(self.replies(b"BO" + b"0" * 64 + b"\r\n"), [])


if __name__ == "__main__":
    unittest.main()
