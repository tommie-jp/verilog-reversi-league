"""league.referee (審判) の試験。違反するプログラムを Python で作って打たせる。"""

import sys
import textwrap
import unittest

from league.opponents import REFERENCE_OPPONENTS
from league.audit import replay
from league.openings import OpeningError
from league.referee import UnsupportedOpening, parse_depth, play_game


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

    def test_times_are_none_without_a_clock(self) -> None:
        # クロックを数えない相手 (参考の相手) の時間は記録しない。実時間は毎回変わるので
        result = play_game(RANDOM, GREEDY)
        self.assertEqual(result.times_us, [None] * len(result.moves))

    def test_times_come_from_the_time_pipe(self) -> None:
        # テストベンチは、考える時間のクロック数を RUP_TIME_FD の口に書いてから返事を出す
        clocked = program(
            """
            import os
            if line == "SB":
                os.write(int(os.environ["RUP_TIME_FD"]), b"27000\\n")
                send(b"MOf5\\r\\n")
            else:
                sys.exit(0)
            """
        )
        result = play_game(clocked, GREEDY)
        self.assertEqual(result.moves[0], "f5")
        self.assertEqual(result.times_us[0], 1000)  # 27,000 クロック = 1 ms
        self.assertIsNone(result.times_us[1])

    def test_time_pipe_garbage_is_not_recorded(self) -> None:
        noisy = program(
            """
            import os
            if line == "SB":
                os.write(int(os.environ["RUP_TIME_FD"]), b"abc\\n")
                send(b"MOf5\\r\\n")
            else:
                sys.exit(0)
            """
        )
        self.assertIsNone(play_game(noisy, GREEDY).times_us[0])

    def test_depth_comes_from_the_last_status_line_before_the_move(self) -> None:
        # RUP の STATUS の行 (ST d=<深さ>) で知らせた深さを、その手の深さとして残す
        thinker = program(
            """
            if line == "SB":
                send(b"ST d=3\\r\\nST d=10 n=123\\r\\nMOf5\\r\\n")
            else:
                sys.exit(0)
            """
        )
        result = play_game(thinker, GREEDY)
        self.assertEqual(result.moves[0], "f5")
        self.assertEqual(result.depths[0], 10)
        self.assertIsNone(result.depths[1])  # 参考の相手は知らせない

    def test_depths_are_none_without_status_lines(self) -> None:
        result = play_game(RANDOM, GREEDY)
        self.assertEqual(result.depths, [None] * len(result.moves))

    def test_parse_depth_takes_only_the_depth_form(self) -> None:
        cases = {
            "ST d=7": 7,
            "ST d=64": 64,
            "ST d=12 n=45000": 12,
            "ST d=0": None,
            "ST d=65": None,
            "ST d=123": None,
            "ST d=x": None,
            "ST thinking": None,
            "STd=7": None,
        }
        for line, depth in cases.items():
            with self.subTest(line=line):
                self.assertEqual(parse_depth(line), depth)

    def test_testbench_timeout_exit_code_is_a_timeout(self) -> None:
        # テストベンチは、クロック数の上限を超えると終了コード 2 で終わる
        slow = program("sys.exit(2)")
        result = play_game(slow, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "timeout"))

    def test_opening_starts_the_game_from_that_position(self) -> None:
        opening = ["f5", "d6", "c3", "d3"]

        result = play_game(GREEDY, RANDOM, opening=opening)

        self.assertEqual(result.reason, "normal")
        self.assertEqual(result.moves[:4], opening)
        self.assertEqual(result.times_us[:4], [None] * 4)
        self.assertEqual(result.depths[:4], [None] * 4)
        # 棋譜は初期局面から打ち直せて、石の数が記録と合う
        board, _ = replay(result.moves, "試験")
        self.assertEqual((board.count("black"), board.count("white")), (result.black_discs, result.white_discs))

    def test_opening_changes_the_game(self) -> None:
        plain = play_game(GREEDY, GREEDY)
        varied = play_game(GREEDY, GREEDY, opening=["f5", "d6", "c3", "d3"])

        self.assertNotEqual(plain.moves, varied.moves)

    def test_opening_needs_programs_that_take_board_lines(self) -> None:
        # CA に BO を入れないプログラム
        plain = program('''
            if line == "CA": send(b"+CA PI VE CA SB SW MO PA EB EW ED\\r\\n")
        ''')

        with self.assertRaisesRegex(UnsupportedOpening, "BO を受け取れない"):
            play_game(GREEDY, plain, opening=["f5", "d6"])

    def test_opening_with_a_program_that_does_not_answer_is_an_error(self) -> None:
        silent = program("pass")

        with self.assertRaises(UnsupportedOpening):
            play_game(GREEDY, silent, move_timeout_s=0.5, opening=["f5", "d6"])

    def test_illegal_opening_is_rejected_before_starting(self) -> None:
        with self.assertRaises(OpeningError):
            play_game(GREEDY, RANDOM, opening=["a1", "d6"])

    def test_resign_loses(self) -> None:
        resigner = program('if line == "SB": send(b"EN\\r\\n")')
        result = play_game(resigner, GREEDY)
        self.assertEqual((result.winner, result.reason), ("white", "resign"))


if __name__ == "__main__":
    unittest.main()
