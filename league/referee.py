"""審判。2 つのプログラムを起動し、標準入出力で RUP の行を中継して 1 局打たせる。

- 合法手と終局は審判が自分で判定する。プログラムの申告 (BS など) は信じない。
- 違反 (合法でない手・書式の違反・時間切れ・応答なし) は、その局の負けにする。
- 考える時間の上限は、Verilog ならテストベンチ (harness/) がクロック数で数える。
  制限時間は 1 手 1 分 (16.2 億クロック)。テストベンチは考える時間のクロック数を審判に渡し、審判は棋譜に時間を残す。
  考える時間に、返事を UART で送る時間は入らない (harness/harness.cpp の先頭を参照)。
  審判の実時間の上限は、止まったプログラムを打ち切るための予備。
- 手を送る前に STATUS の行 (ST d=<深さ>) が来れば、読んだ深さとして棋譜に残す。CPU の申告なので、判定には使わない。
- 開始局面 (序盤の手の並び) を渡すと、その局面を BO の行で両方に渡してから打たせる (手元で強さを比べるとき用)。
  棋譜の頭には序盤の手が入り、その手の時間と深さは None。BO を受け取れないプログラムとは打たせない。

使い方:
    python3 -m league.referee --black "<コマンド>" --white "<コマンド>" [--opening f5d6c3d3] [--verbose]
結果を JSON で標準出力に出す。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import selectors
import shlex
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, field

from league.board import BLACK, WHITE, Board, other, parse_square, square_name
from league.openings import BOARD_PREFIX, board_line, opening_board, parse_opening

# 1 手の実時間の上限。CPU の制限時間 (1 手 1 分) は、テストベンチがクロック数で数える。
# こちらは、プログラムが固まったときに対局を終わらせるための保険で、シミュレーションが遅くても届かない長さにする
DEFAULT_MOVE_TIMEOUT_S = 600.0
# Tang Nano 9K のクロック。クロック数を時間に直すのに使う
CLOCK_HZ = 27_000_000
# テストベンチに、考える時間のクロック数を書く口 (ファイル記述子) の番号を伝える環境変数。
# CPU の出力 (標準出力) とは別の口なので、CPU は時間を偽れない
TIME_FD_ENV = "RUP_TIME_FD"
# テストベンチが、クロック数の上限を超えたときの終了コード (harness/harness.cpp の kExitTimeout)
EXIT_CODE_TIMEOUT = 2
MAX_CLOCK_DIGITS = 18
MAX_LINE_BYTES = 256
# 手を待つ間に読み流してよい行 (ST・BS・+PI など) の数
MAX_IGNORED_LINES = 64
# 終局を知らせたあと、プログラムが自分で終わるのを待つ時間
EXIT_GRACE_S = 5.0

# 手を待つ間に読み流す行の頭。判定には使わない
IGNORED_PREFIXES = ("+", "-", "ST", "BS", "RE", "RS", "X")
# 読んだ深さを知らせる STATUS の行 (RUP の ST<text>)。深さは 1〜64 手
DEPTH_PATTERN = re.compile(r"ST d=([0-9]{1,2})(?: .*)?", re.ASCII)
MAX_DEPTH = 64

# 受け取れる行の一覧を聞く行と、その返事の頭 (RUP の CA)
CAPABILITY_QUERY = "CA"
CAPABILITY_REPLY_PREFIX = "+CA "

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
    # 手ごとの、考える時間 (マイクロ秒)。クロックを数えない相手 (参考の相手) の手は None
    times_us: list[int | None] = field(default_factory=list)
    # 手ごとの、CPU が知らせた読みの深さ (ST d=<深さ>)。知らせなかった手は None
    depths: list[int | None] = field(default_factory=list)


@dataclass(frozen=True)
class MoveReport:
    """1 手進んだあとの様子。打っている最中の進み具合を見せるのに使う。"""

    number: int  # 何手目か (パスも数える)
    color: str  # 打った側
    move: str  # 升の名前か "pass"
    black_discs: int
    white_discs: int
    depth: int | None
    time_us: int | None = None  # 考えた時間 (シミュレーションのクロックで数えたもの)。数えない相手は None


def clocks_to_us(clocks: int) -> int:
    return round(clocks * 1_000_000 / CLOCK_HZ)


class Program:
    """標準入出力で RUP を話すプログラム 1 つ。"""

    def __init__(self, command: list[str], name: str) -> None:
        self.name = name
        self._time_fd, child_time_fd = os.pipe()
        try:
            self._proc = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=None,  # テストベンチの「時間切れ」などの表示をそのまま見せる
                pass_fds=(child_time_fd,),
                env={**os.environ, TIME_FD_ENV: str(child_time_fd)},
            )
        except BaseException:
            os.close(self._time_fd)
            raise
        finally:
            os.close(child_time_fd)
        os.set_blocking(self._time_fd, False)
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
                    raise self._ended()
                self._buffer += chunk
        raw, self._buffer = self._buffer.split(b"\n", 1)
        if not raw.endswith(b"\r"):
            raise Violation(REASON_BAD_LINE, f"{self.name} の行が CR+LF で終わっていない: {raw!r}")
        try:
            return raw[:-1].decode("ascii")
        except UnicodeDecodeError as error:
            raise Violation(REASON_BAD_LINE, f"{self.name} の行に ASCII でない文字: {raw!r}") from error

    def _ended(self) -> Violation:
        """答えずに終わった理由。テストベンチがクロック数の上限で終わったのなら、時間切れ。"""
        try:
            code = self._proc.wait(timeout=EXIT_GRACE_S)
        except subprocess.TimeoutExpired:
            code = None
        if code == EXIT_CODE_TIMEOUT:
            return Violation(REASON_TIMEOUT, f"{self.name} が制限時間までに答えない")
        return Violation(REASON_NO_RESPONSE, f"{self.name} が答えずに終わった")

    def take_time_us(self) -> int | None:
        """直前の手の考える時間。テストベンチは、返事の行を出す前にクロック数を時間の口に書く。

        クロックを数えないプログラム (参考の相手) は何も書かないので None。数でないものも記録しない。
        """
        try:
            data = os.read(self._time_fd, 4096)
        except BlockingIOError:
            return None
        lines = data.split(b"\n")[:-1]  # 改行で終わっていない切れ端は使わない
        if not lines or not lines[-1].isdigit() or len(lines[-1]) > MAX_CLOCK_DIGITS:
            return None
        return clocks_to_us(int(lines[-1]))

    def close(self) -> None:
        os.close(self._time_fd)
        try:
            self._stdin.close()
        except OSError:
            pass
        try:
            self._proc.wait(timeout=EXIT_GRACE_S)
        except subprocess.TimeoutExpired:
            self._proc.kill()
            self._proc.wait()


class UnsupportedOpening(Exception):
    """開始局面を受け取れない (BO に対応していない) プログラム。違反ではなく、使い方の誤り。"""


def _require_board_support(program: Program, timeout_s: float, log: list[str]) -> None:
    """プログラムが BO を受け取れるかを CA で確かめる。受け取れなければ UnsupportedOpening。"""
    program.send(CAPABILITY_QUERY)
    for _ in range(MAX_IGNORED_LINES):
        line = program.read_line(timeout_s)
        log.append(f"{program.name} > {line}")
        if line.startswith(CAPABILITY_REPLY_PREFIX):
            break
    else:
        raise UnsupportedOpening(f"{program.name} が CA に答えない")
    if BOARD_PREFIX not in line.removeprefix(CAPABILITY_REPLY_PREFIX).split():
        raise UnsupportedOpening(f"{program.name} は BO を受け取れないので、開始局面を変えて打たせられない")
    program.take_time_us()  # CA の返事にかかった時間は、棋譜に入れない


def parse_depth(line: str) -> int | None:
    """ST d=<深さ> の行から、読んだ深さを取り出す。形が違うか、深さがありえなければ None。"""
    match = DEPTH_PATTERN.fullmatch(line)
    if match is None:
        return None
    depth = int(match.group(1))
    return depth if 1 <= depth <= MAX_DEPTH else None


def _read_decision(program: Program, timeout_s: float, log: list[str]) -> tuple[str, int | None]:
    """手番のプログラムから、手 (MOxx)・パス (PA)・投了 (EN) の行を読む。それ以外の行は読み流す。

    (手の行, 読んだ深さ) を返す。深さは、手の前に来た最後の ST d=<深さ> の行から取る。無ければ None。
    """
    depth = None
    for _ in range(MAX_IGNORED_LINES):
        line = program.read_line(timeout_s)
        log.append(f"{program.name} > {line}")
        if line.startswith("ST"):
            depth = parse_depth(line)
        if line.startswith(IGNORED_PREFIXES) or line == "":
            continue
        return line, depth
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
    on_move: Callable[[MoveReport], None] | None = None,
    opening: list[str] | None = None,
) -> GameResult:
    """1 局打たせて結果を返す。on_move を渡すと、1 手 (パスも) 進むたびに呼ぶ。

    opening (初期局面からの手の並び) を渡すと、その局面から打たせる。
    合法でない並びなら OpeningError、BO を受け取れないプログラムがあれば UnsupportedOpening。
    on_move の手の番号は、opening の手も数えた番号になる。
    """
    log = [] if log is None else log
    opening = [] if opening is None else opening
    start = opening_board(opening) if opening else Board.initial()
    programs = {
        BLACK: Program(black_command, black_name),
        WHITE: Program(white_command, white_name),
    }
    board = start
    moves: list[str] = list(opening)
    times_us: list[int | None] = [None] * len(opening)
    depths: list[int | None] = [None] * len(opening)
    color = BLACK
    winner, reason, detail = "", REASON_NORMAL, ""
    try:
        if opening:
            # 白から先に確かめて渡す。黒は SB を受けるとすぐ考え始める
            for program in (programs[WHITE], programs[BLACK]):
                try:
                    _require_board_support(program, move_timeout_s, log)
                    program.send(board_line(start))
                except Violation as violation:
                    raise UnsupportedOpening(f"開始局面を渡せない: {violation.detail}") from violation
        programs[BLACK].send("SB")
        programs[WHITE].send("SW")
        while not board.is_over():
            mover = programs[color]
            try:
                line, depth = _read_decision(mover, move_timeout_s, log)
                board, forward = _apply_decision(board, color, line, mover.name)
            except Violation as violation:
                winner, reason, detail = other(color), violation.reason, violation.detail
                break
            moves.append(forward[2:] if forward.startswith("MO") else "pass")
            times_us.append(mover.take_time_us())
            depths.append(depth)
            if on_move is not None:
                on_move(
                    MoveReport(
                        number=len(moves),
                        color=color,
                        move=moves[-1],
                        black_discs=board.count(BLACK),
                        white_discs=board.count(WHITE),
                        depth=depth,
                        time_us=times_us[-1],
                    )
                )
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
        times_us=times_us,
        depths=depths,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="2 つのプログラムを 1 局打たせる")
    parser.add_argument("--black", required=True, help="黒のプログラムのコマンド")
    parser.add_argument("--white", required=True, help="白のプログラムのコマンド")
    parser.add_argument("--black-name", default=BLACK)
    parser.add_argument("--white-name", default=WHITE)
    parser.add_argument("--timeout", type=float, default=DEFAULT_MOVE_TIMEOUT_S, help="1 手の実時間の上限 (秒)")
    parser.add_argument("--opening", default="", help="開始局面。初期局面からの手の並び (例: f5d6c3d3)")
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
        parse_opening(args.opening),
    )
    if args.verbose:
        print("\n".join(log), file=sys.stderr)
    json.dump(asdict(result), sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
