"""審判。2 つのプログラムを起動し、標準入出力で RUP の行を中継して 1 局打たせる。

- 合法手と終局は審判が自分で判定する。プログラムの申告 (BS など) は信じない。
- 違反 (合法でない手・書式の違反・時間切れ・応答なし) は、その局の負けにする。
- 考える時間の上限は、Verilog ならテストベンチ (harness/) がクロック数で数える。
  審判の実時間の上限は、止まったプログラムを打ち切るための予備。

使い方:
    python3 -m league.referee --black "<コマンド>" --white "<コマンド>" [--verbose]
結果を JSON で標準出力に出す。
"""

from __future__ import annotations

import argparse
import json
import os
import selectors
import shlex
import subprocess
import sys
import time
from dataclasses import asdict, dataclass, field

from league.board import BLACK, WHITE, Board, other, parse_square, square_name

DEFAULT_MOVE_TIMEOUT_S = 60.0
MAX_LINE_BYTES = 256
# 手を待つ間に読み流してよい行 (ST・BS・+PI など) の数
MAX_IGNORED_LINES = 64
# 終局を知らせたあと、プログラムが自分で終わるのを待つ時間
EXIT_GRACE_S = 5.0

# 手を待つ間に読み流す行の頭。判定には使わない
IGNORED_PREFIXES = ("+", "-", "ST", "BS", "RE", "RS", "X")

# 終局の理由
REASON_NORMAL = "normal"
REASON_ILLEGAL_MOVE = "illegal_move"
REASON_BAD_LINE = "bad_line"
REASON_TIMEOUT = "timeout"
REASON_NO_RESPONSE = "no_response"
REASON_RESIGN = "resign"
REASONS = (
    REASON_NORMAL,
    REASON_ILLEGAL_MOVE,
    REASON_BAD_LINE,
    REASON_TIMEOUT,
    REASON_NO_RESPONSE,
    REASON_RESIGN,
)


class Violation(Exception):
    """プログラムの違反。その局の負けになる。"""

    def __init__(self, reason: str, detail: str) -> None:
        super().__init__(detail)
        self.reason = reason
        self.detail = detail


@dataclass(frozen=True)
class GameResult:
    black: str
    white: str
    winner: str  # "black" / "white" / "draw"
    reason: str  # REASONS のどれか
    detail: str
    black_discs: int
    white_discs: int
    moves: list[str] = field(default_factory=list)


class Program:
    """標準入出力で RUP を話すプログラム 1 つ。"""

    def __init__(self, command: list[str], name: str) -> None:
        self.name = name
        self._proc = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=None,  # テストベンチの「時間切れ」などの表示をそのまま見せる
        )
        assert self._proc.stdin is not None and self._proc.stdout is not None
        self._stdin = self._proc.stdin
        self._stdout_fd = self._proc.stdout.fileno()
        os.set_blocking(self._stdout_fd, False)
        self._buffer = b""

    def send(self, line: str) -> None:
        try:
            self._stdin.write(line.encode("ascii") + b"\r\n")
            self._stdin.flush()
        except (BrokenPipeError, OSError) as error:
            raise Violation(REASON_NO_RESPONSE, f"{self.name} が終わっている: {error}") from error

    def read_line(self, timeout_s: float) -> str:
        """CR+LF で終わる 1 行を読み、CR+LF を除いて返す。"""
        deadline = time.monotonic() + timeout_s
        with selectors.DefaultSelector() as selector:
            selector.register(self._stdout_fd, selectors.EVENT_READ)
            while b"\n" not in self._buffer:
                if len(self._buffer) > MAX_LINE_BYTES:
                    raise Violation(REASON_BAD_LINE, f"{self.name} の行が長すぎる")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise Violation(REASON_TIMEOUT, f"{self.name} が {timeout_s:.0f} 秒以内に答えない")
                if not selector.select(remaining):
                    continue
                chunk = os.read(self._stdout_fd, 4096)
                if not chunk:
                    raise Violation(REASON_NO_RESPONSE, f"{self.name} が答えずに終わった")
                self._buffer += chunk
        raw, self._buffer = self._buffer.split(b"\n", 1)
        if not raw.endswith(b"\r"):
            raise Violation(REASON_BAD_LINE, f"{self.name} の行が CR+LF で終わっていない: {raw!r}")
        try:
            return raw[:-1].decode("ascii")
        except UnicodeDecodeError as error:
            raise Violation(REASON_BAD_LINE, f"{self.name} の行に ASCII でない文字: {raw!r}") from error

    def close(self) -> None:
        try:
            self._stdin.close()
        except OSError:
            pass
        try:
            self._proc.wait(timeout=EXIT_GRACE_S)
        except subprocess.TimeoutExpired:
            self._proc.kill()
            self._proc.wait()


def _read_decision(program: Program, timeout_s: float, log: list[str]) -> str:
    """手番のプログラムから、手 (MOxx)・パス (PA)・投了 (EN) の行を読む。それ以外の行は読み流す。"""
    for _ in range(MAX_IGNORED_LINES):
        line = program.read_line(timeout_s)
        log.append(f"{program.name} > {line}")
        if line.startswith(IGNORED_PREFIXES) or line == "":
            continue
        return line
    raise Violation(REASON_BAD_LINE, f"{program.name} が手を送らずに行を送り続けた")


def _apply_decision(board: Board, color: str, line: str, name: str) -> tuple[Board, str]:
    """手番の行を確かめて局面を進める。(新しい局面, 相手に伝える行) を返す。"""
    if line == "EN":
        raise Violation(REASON_RESIGN, f"{name} が投了した")
    if line == "PA":
        if board.moves(color):
            raise Violation(REASON_ILLEGAL_MOVE, f"{name} は打てる手があるのにパスした")
        return board, "PA"
    if line.startswith("MO"):
        index = parse_square(line[2:])
        if index is None:
            raise Violation(REASON_BAD_LINE, f"{name} の手の書式が違う: {line}")
        if not board.is_legal(color, index):
            raise Violation(REASON_ILLEGAL_MOVE, f"{name} の {square_name(index)} は合法手でない")
        return board.play(color, index), "MO" + square_name(index)
    raise Violation(REASON_BAD_LINE, f"{name} から思わぬ行: {line}")


def _end_line(winner: str) -> str:
    return {BLACK: "EB", WHITE: "EW"}.get(winner, "ED")


def play_game(
    black_command: list[str],
    white_command: list[str],
    black_name: str = BLACK,
    white_name: str = WHITE,
    move_timeout_s: float = DEFAULT_MOVE_TIMEOUT_S,
    log: list[str] | None = None,
) -> GameResult:
    """1 局打たせて結果を返す。"""
    log = [] if log is None else log
    programs = {
        BLACK: Program(black_command, black_name),
        WHITE: Program(white_command, white_name),
    }
    board = Board.initial()
    moves: list[str] = []
    color = BLACK
    winner, reason, detail = "", REASON_NORMAL, ""
    try:
        programs[BLACK].send("SB")
        programs[WHITE].send("SW")
        while not board.is_over():
            mover = programs[color]
            try:
                line = _read_decision(mover, move_timeout_s, log)
                board, forward = _apply_decision(board, color, line, mover.name)
            except Violation as violation:
                winner, reason, detail = other(color), violation.reason, violation.detail
                break
            moves.append(forward[2:] if forward.startswith("MO") else "pass")
            if board.is_over():
                break
            try:
                programs[other(color)].send(forward)
            except Violation as violation:
                winner, reason, detail = color, violation.reason, violation.detail
                break
            color = other(color)
        if reason == REASON_NORMAL:
            black_discs, white_discs = board.count(BLACK), board.count(WHITE)
            winner = BLACK if black_discs > white_discs else WHITE if white_discs > black_discs else "draw"
        for program in programs.values():
            try:
                program.send(_end_line(winner))
            except Violation:
                pass
    finally:
        for program in programs.values():
            program.close()
    return GameResult(
        black=black_name,
        white=white_name,
        winner=winner,
        reason=reason,
        detail=detail,
        black_discs=board.count(BLACK),
        white_discs=board.count(WHITE),
        moves=moves,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="2 つのプログラムを 1 局打たせる")
    parser.add_argument("--black", required=True, help="黒のプログラムのコマンド")
    parser.add_argument("--white", required=True, help="白のプログラムのコマンド")
    parser.add_argument("--black-name", default=BLACK)
    parser.add_argument("--white-name", default=WHITE)
    parser.add_argument("--timeout", type=float, default=DEFAULT_MOVE_TIMEOUT_S, help="1 手の実時間の上限 (秒)")
    parser.add_argument("--verbose", action="store_true", help="やりとりした行を標準エラーに出す")
    args = parser.parse_args()

    log: list[str] = []
    result = play_game(
        shlex.split(args.black),
        shlex.split(args.white),
        args.black_name,
        args.white_name,
        args.timeout,
        log,
    )
    if args.verbose:
        print("\n".join(log), file=sys.stderr)
    json.dump(asdict(result), sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
