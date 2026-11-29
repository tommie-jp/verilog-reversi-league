"""league.board (リバーシの規則) の試験。"""

import unittest

from league.board import BLACK, WHITE, Board, bits_to_indices, parse_square, square_name


def names(bits: int) -> list[str]:
    return sorted(square_name(i) for i in bits_to_indices(bits))


class SquareTest(unittest.TestCase):
    def test_square_name_and_parse_are_inverse(self) -> None:
        for index in range(64):
            self.assertEqual(parse_square(square_name(index)), index)

    def test_corners(self) -> None:
        self.assertEqual(square_name(0), "a1")
        self.assertEqual(square_name(7), "h1")
        self.assertEqual(square_name(56), "a8")
        self.assertEqual(square_name(63), "h8")

    def test_parse_rejects_bad_text(self) -> None:
        for text in ("", "a", "i1", "a9", "A1", "a0", "a10"):
            self.assertIsNone(parse_square(text))


class BoardTest(unittest.TestCase):
    def test_initial_moves_for_black(self) -> None:
        self.assertEqual(names(Board.initial().moves(BLACK)), ["c4", "d3", "e6", "f5"])

    def test_initial_moves_for_white(self) -> None:
        self.assertEqual(names(Board.initial().moves(WHITE)), ["c5", "d6", "e3", "f4"])

    def test_play_flips_and_returns_new_board(self) -> None:
        start = Board.initial()
        after = start.play(BLACK, parse_square("f5"))
        self.assertEqual((after.count(BLACK), after.count(WHITE)), (4, 1))
        self.assertEqual((start.count(BLACK), start.count(WHITE)), (2, 2))  # 元の局面は変わらない

    def test_play_rejects_illegal_move(self) -> None:
        with self.assertRaises(ValueError):
            Board.initial().play(BLACK, parse_square("a1"))

    def test_no_wraparound_across_edges(self) -> None:
        # h1 の黒の右には何もない。a2 の白を挟んで h1 から打てるように見えても、回り込まない
        board = Board(black=1 << parse_square("h1"), white=1 << parse_square("a2"))
        self.assertEqual(board.moves(BLACK), 0)

    def test_flips_in_several_directions(self) -> None:
        # d4 に打つと、右 (e4) と下 (d5) の白が返る
        black = (1 << parse_square("f4")) | (1 << parse_square("d6"))
        white = (1 << parse_square("e4")) | (1 << parse_square("d5"))
        after = Board(black, white).play(BLACK, parse_square("d4"))
        self.assertEqual(after.white, 0)
        self.assertEqual(after.count(BLACK), 5)

    def test_game_over_when_neither_can_move(self) -> None:
        self.assertTrue(Board(black=1, white=0).is_over())
        self.assertFalse(Board.initial().is_over())


if __name__ == "__main__":
    unittest.main()
