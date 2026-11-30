"""league.openings (開始局面) の試験。"""

import tempfile
import unittest
from pathlib import Path

from league.board import BLACK, Board
from league.openings import (
    OpeningError,
    board_line,
    enumerate_openings,
    load_openings,
    opening_board,
    parse_board_line,
    parse_opening,
)

# RUP §8 の例。初期局面
INITIAL_LINE = "BO0000000000000000000000000002100000012000000000000000000000000000"


class OpeningTest(unittest.TestCase):
    def test_moves_are_split_into_squares(self) -> None:
        self.assertEqual(parse_opening("f5d6c3d3"), ["f5", "d6", "c3", "d3"])

    def test_empty_text_is_the_initial_position(self) -> None:
        self.assertEqual(parse_opening(""), [])

    def test_text_that_is_not_squares_is_rejected(self) -> None:
        for text in ("f5d", "f9d6", "F5d6", "pass"):
            with self.subTest(text=text), self.assertRaises(OpeningError):
                parse_opening(text)

    def test_board_after_opening_matches_playing_the_moves(self) -> None:
        board = opening_board(["f5", "d6"])

        expected = Board.initial().play("black", 37).play("white", 43)
        self.assertEqual(board, expected)

    def test_illegal_move_is_rejected(self) -> None:
        with self.assertRaises(OpeningError):
            opening_board(["a1", "d6"])

    def test_odd_number_of_moves_is_rejected(self) -> None:
        with self.assertRaises(OpeningError):
            opening_board(["f5"])

    def test_initial_board_line_matches_the_protocol_example(self) -> None:
        self.assertEqual(board_line(Board.initial()), INITIAL_LINE)

    def test_board_line_round_trips(self) -> None:
        board = opening_board(["f5", "d6", "c3", "d3"])

        self.assertEqual(parse_board_line(board_line(board)), board)

    def test_malformed_board_line_is_none(self) -> None:
        for line in ("BO", INITIAL_LINE[:-1], INITIAL_LINE + "0", INITIAL_LINE[:-1] + "3", "XX" + INITIAL_LINE[2:]):
            with self.subTest(line=line):
                self.assertIsNone(parse_board_line(line))


class OpeningFileTest(unittest.TestCase):
    def load(self, text: str) -> list[list[str]]:
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "openings.txt"
            path.write_text(text, encoding="utf-8")
            return load_openings(path)

    def test_comments_and_blank_lines_are_skipped(self) -> None:
        openings = self.load("# 序盤\n\nf5d6  # 2 手\nf5f6e6f4\n")

        self.assertEqual(openings, [["f5", "d6"], ["f5", "f6", "e6", "f4"]])

    def test_error_names_the_line(self) -> None:
        with self.assertRaisesRegex(OpeningError, "2 行目"):
            self.load("f5d6\nf5a1\n")

    def test_file_without_openings_is_rejected(self) -> None:
        with self.assertRaises(OpeningError):
            self.load("# 何もない\n")


class EnumerateTest(unittest.TestCase):
    def test_two_plies_give_the_three_known_openings(self) -> None:
        # 黒の 1 手目は 4 通りとも同じ形。白の 2 手目で縦取り・斜め取り・並び取りの 3 つに分かれる
        self.assertEqual(len(enumerate_openings(2)), 3)

    def test_every_opening_is_legal_and_distinct(self) -> None:
        openings = enumerate_openings(4)

        boards = [opening_board(moves) for moves in openings]
        self.assertEqual(len(set(boards)), len(boards))
        self.assertTrue(all(board.moves(BLACK) for board in boards))


if __name__ == "__main__":
    unittest.main()
