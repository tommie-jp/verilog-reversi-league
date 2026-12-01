"""総当たり。挑戦する CPU を、相手の全員と、黒と白を入れ替えて 2 局ずつ打たせる。

参加者の CPU は、scripts/build.sh で作った Verilator のプログラム
(<build>/<ID>/<CPU 名>/Vreversi_top) を使う。参考の相手は Python のプログラム。
同じ参加者の CPU どうしも打たせる (作り方を変えた CPU どうしの強さを比べられるように)。

使い方:
    python3 -m league.run --challenger alice/01-verilog-legal-min [--challenger alice/v2] \\
        [--opponent bob/fast ...] [--opponent ref/random ...] [--all-opponents | --only-challengers] \\
        [--openings openings.txt] [--build build] [--max-clocks N] [--jobs N] [--output results.json]
    python3 -m league.run --round-robin [--build build] [--max-clocks N] [--jobs N] [--output results.json]
--opponent を省くと、参考の相手の全員と打つ。--all-opponents なら、main にいる全員の対戦に出す CPU とも打ち、
挑戦する CPU どうしも打つ (同じ参加者の CPU どうしも打つ)。
--only-challengers なら、挑戦する CPU どうしだけで打つ (league.toml の [battle] opponents = "own")。
--round-robin は、main にいる全員の対戦に出す CPU どうしと、参考の相手とを、1 組 2 局ずつ打たせる (順位表用)。
--previous-history <前回の history.json> を付けると、前回の順位が高い CPU どうしの組から打つ
(順位の無い新しい CPU の組は後、参考の相手との組は最後)。読めなければ、警告を出して元の順で打つ。
--progress <ファイル> を付けると、1 手ごとの進み具合をそのファイルに書き足す (python3 -m league.progress で見る)。
--output も付けていれば、1 局終わるたびに、そこまでに終わった局の結果を --output に書く。
--report-seconds N を付けると、N 秒ごとに進み具合の表を標準エラーに出す (CI のログで途中の様子を見る。
league/progress_log.py を参照)。--progress が無ければ、進み具合は一時ファイルに書く。
--openings を付けると、ファイルの開始局面の 1 つずつから、どの組も 2 局ずつ打たせる (手元で強さを比べるとき用。
league/openings.py を参照)。打つ全員が RUP の BO を受け取れなければならない。--round-robin とは一緒に使えない。
--jobs を付けると、その数の局を同時に打たせる。考える時間はクロック数で数えるので、同時に打っても結果は変わらない。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path

from league.entries import all_active_cpus
from league.openings import OpeningError, load_openings
from league.opponents import REFERENCE_OPPONENTS
from league.history import HistoryError, load_history
from league.progress import ProgressWriter
from league.progress_log import ProgressLog
from league.referee import CLOCK_HZ, GameResult, MoveReport, UnsupportedOpening, play_game
from league.ranking import ranking
from league.results import MAX_DETAIL_CHARS, RESULTS_VERSION

REFERENCE_PREFIX = "ref/"
MOVE_TIME_LIMIT_S = 60  # 制限時間は 1 手 1 分。超えると時間切れで、その局の負け
DEFAULT_MAX_CLOCKS = MOVE_TIME_LIMIT_S * CLOCK_HZ  # 16.2 億クロック (27 MHz)


@dataclass(frozen=True)
class Contestant:
    name: str
    kind: str  # "hdl" / "reference"
    command: list[str]


def hdl_contestant(name: str, build: Path, max_clocks: int) -> Contestant:
    binary = build / name / "Vreversi_top"
    if not binary.is_file():
        raise SystemExit(f"エラー: {binary} がありません。scripts/build.sh で作ってください")
    return Contestant(name, "hdl", [str(binary), "--max-clocks", str(max_clocks)])


def reference_contestant(name: str) -> Contestant:
    key = name.removeprefix(REFERENCE_PREFIX)
    if key not in REFERENCE_OPPONENTS:
        raise SystemExit(f"エラー: 参考の相手 {name} はありません ({', '.join(REFERENCE_OPPONENTS)})")
    return Contestant(name, "reference", REFERENCE_OPPONENTS[key])


def contestant(name: str, build: Path, max_clocks: int) -> Contestant:
    if name.startswith(REFERENCE_PREFIX):
        return reference_contestant(name)
    return hdl_contestant(name, build, max_clocks)


def printable(text: str) -> str:
    """CPU が送った行が入ることがあるので、表示できない文字を ? にする。"""
    return "".join(ch if ch.isprintable() else "?" for ch in text)


def game_record(result: GameResult) -> dict[str, object]:
    return {
        "black": result.black,
        "white": result.white,
        "winner": result.winner,
        "reason": result.reason,
        "detail": printable(result.detail)[:MAX_DETAIL_CHARS],
        "black_discs": result.black_discs,
        "white_discs": result.white_discs,
        "plies": len(result.moves),
        "moves": list(result.moves),
        "times_us": list(result.times_us),
        "depths": list(result.depths),
    }


Pair = tuple[Contestant, Contestant]  # (黒, 白)
Opening = list[str]  # 初期局面からの手の並び。空なら初期局面から打つ
INITIAL_POSITION: list[Opening] = [[]]


def both_colors(a: Contestant, b: Contestant) -> list[Pair]:
    return [(a, b), (b, a)]


def challenge_pairs(
    challengers: list[Contestant], opponents: list[Contestant], among_challengers: bool = False
) -> list[Pair]:
    """挑戦する CPU と相手の全員。among_challengers なら、挑戦する CPU どうしの各組も足す。

    挑戦する CPU どうしの組は先に打つ。両方が考えるので一番長くかかり、
    先に始めたほうが全体が早く終わるうえ、気になる局の結果も早く出る。
    その中でも、後に並ぶ CPU (たいてい新しく作ったもの) どうしの組を先にする。
    """
    pairs: list[Pair] = []
    if among_challengers:
        latest_first = challengers[::-1]
        pairs += [
            pair
            for i, challenger in enumerate(latest_first)
            for other in latest_first[i + 1 :]
            for pair in both_colors(challenger, other)
        ]
    pairs += [
        pair
        for challenger in challengers
        for opponent in opponents
        for pair in both_colors(challenger, opponent)
    ]
    return pairs


def round_robin_pairs(
    cpus: list[Contestant], references: list[Contestant], ranks: dict[str, int] | None = None
) -> list[Pair]:
    """CPU どうしの各組と、CPU と参考の相手の各組。参考の相手どうしは打たせない。

    ranks (前回の順位) を渡すと、rank_order() の順に並べる。
    """
    pairs: list[Pair] = []
    for i, cpu in enumerate(cpus):
        for other in cpus[i + 1 :]:
            pairs += both_colors(cpu, other)
        for reference in references:
            pairs += both_colors(cpu, reference)
    return pairs if ranks is None else rank_order(pairs, ranks)


def rank_order(pairs: list[Pair], ranks: dict[str, int]) -> list[Pair]:
    """前回の順位が高い CPU どうしの組から並べる。元の並びは変えず、並べ替えた新しい並びを返す。

    - CPU どうしの組は、2 つの順位のうち低いほう、次に高いほうの順 (1 位と 2 位、1 位と 3 位、2 位と 3 位、…)
    - 順位の無い CPU (前回いなかった新しい CPU) は、どの順位よりも低いとみなす
    - 参考の相手との組は、CPU どうしの組の後。その中では CPU の順位の順
    同じ順なら元の並びのまま (黒と白を入れ替えた 2 局は並んだまま)。
    同時に打つ局の数は限られるので、先に並べた組が先に始まり、上位どうしの結果が早く出る。
    """
    unranked = len(ranks) + 1

    def rank(contestant: Contestant) -> int:
        return ranks.get(contestant.name, unranked)

    def key(pair: Pair) -> tuple[int, int, int]:
        black, white = pair
        hdl = [c for c in pair if c.kind == "hdl"]
        if len(hdl) < 2:
            return (1, rank(hdl[0]) if hdl else unranked, 0)
        low, high = sorted((rank(black), rank(white)), reverse=True)
        return (0, low, high)

    return sorted(pairs, key=key)


def previous_ranks(path: Path) -> dict[str, int]:
    """前回の history.json の一番新しい回の、CPU の順位。読めなければ警告を出して空にする (元の順で打つ)。"""
    try:
        history = load_history(path)
    except (HistoryError, OSError, ValueError) as error:
        print(f"警告: 前回の順位を読めないので、元の順で打つ ({error})", file=sys.stderr)
        return {}
    if not history["rounds"]:
        return {}
    return {row["name"]: row["rank"] for row in ranking(history["rounds"][0]["results"])}


def play_pair(
    pair: Pair, opening: Opening | None = None, index: int = 0, progress: ProgressWriter | None = None
) -> dict[str, object]:
    """1 局打たせる。progress を渡すと、1 手ごとと終局を、打つ局の並びの中の番号 index の局として書き足す。"""
    black, white = pair
    opening = [] if opening is None else opening

    def report(move: MoveReport) -> None:
        if progress is not None:
            progress.move(
                index,
                number=move.number,
                color=move.color,
                move=move.move,
                black_discs=move.black_discs,
                white_discs=move.white_discs,
                depth=move.depth,
                time_us=move.time_us,
            )

    if progress is not None:
        progress.start(index)
    result = play_game(black.command, white.command, black.name, white.name, on_move=report, opening=opening)
    if progress is not None:
        progress.end(
            index,
            winner=result.winner,
            reason=result.reason,
            black_discs=result.black_discs,
            white_discs=result.white_discs,
        )
    start = f" [{''.join(opening)}]" if opening else ""
    print(
        f"{black.name} (黒) {result.black_discs}-{result.white_discs} {white.name} (白){start}: "
        f"{result.winner} {result.reason} {result.detail}",
        file=sys.stderr,
        flush=True,
    )
    return game_record(result)


def results_record(
    games: list[dict[str, object]], challengers: list[Contestant], everyone: list[Contestant]
) -> dict[str, object]:
    players = {c.name: c.kind for c in everyone}
    return {"version": RESULTS_VERSION, "challengers": [c.name for c in challengers], "players": players, "games": games}


def play_pairs(
    pairs: list[Pair],
    challengers: list[Contestant],
    everyone: list[Contestant],
    jobs: int = 1,
    openings: list[Opening] | None = None,
    progress: ProgressWriter | None = None,
    on_game_done: Callable[[dict[str, object]], None] | None = None,
) -> dict[str, object]:
    """pairs を、openings の開始局面の 1 つずつから打たせる (省くと初期局面から)。

    jobs 局を同時に打たせても、games の並びは変わらない (開始局面ごとに、pairs の並びのまま)。
    progress を渡すと、1 手ごとの進み具合を書き足す。
    on_game_done を渡すと、1 局終わるたびに、そこまでに終わった局だけの結果で呼ぶ。
    """
    openings = INITIAL_POSITION if openings is None else openings
    schedule = [(pair, opening) for opening in openings for pair in pairs]
    if progress is not None:
        progress.pairs([(black.name, white.name) for (black, white), _ in schedule])
    finished: dict[int, dict[str, object]] = {}
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        futures = {
            pool.submit(play_pair, pair, opening, index, progress): index
            for index, (pair, opening) in enumerate(schedule)
        }
        for future in as_completed(futures):
            finished = {**finished, futures[future]: future.result()}
            if on_game_done is not None:
                on_game_done(results_record([finished[i] for i in sorted(finished)], challengers, everyone))
    return results_record([finished[i] for i in range(len(schedule))], challengers, everyone)


@dataclass(frozen=True)
class Reporting:
    """打っている最中に外へ見せるもの。どちらも省ける。"""

    progress: ProgressWriter | None = None
    on_game_done: Callable[[dict[str, object]], None] | None = None


def run_league(
    challengers: list[Contestant],
    opponents: list[Contestant],
    among_challengers: bool = False,
    jobs: int = 1,
    openings: list[Opening] | None = None,
    reporting: Reporting = Reporting(),
) -> dict[str, object]:
    pairs = challenge_pairs(challengers, opponents, among_challengers)
    return play_pairs(
        pairs,
        challengers,
        challengers + opponents,
        jobs,
        openings=openings,
        progress=reporting.progress,
        on_game_done=reporting.on_game_done,
    )


def run_round_robin(
    build: Path,
    max_clocks: int,
    jobs: int = 1,
    reporting: Reporting = Reporting(),
    ranks: dict[str, int] | None = None,
) -> dict[str, object]:
    """ranks (前回の順位) を渡すと、前回の順位が高い CPU どうしの組から打つ。"""
    cpus = [hdl_contestant(cpu.full_name, build, max_clocks) for cpu in all_active_cpus()]
    if not cpus:
        raise SystemExit("エラー: 対戦に出す CPU が 1 つもありません")
    references = [reference_contestant(REFERENCE_PREFIX + key) for key in REFERENCE_OPPONENTS]
    if ranks:
        shown = ", ".join(f"{cpu.name} ({ranks[cpu.name]} 位)" if cpu.name in ranks else f"{cpu.name} (順位なし)" for cpu in cpus)
        print(f"前回の順位の高い組から打つ: {shown}", file=sys.stderr, flush=True)
    pairs = round_robin_pairs(cpus, references, ranks)
    return play_pairs(
        pairs, cpus, cpus + references, jobs, progress=reporting.progress, on_game_done=reporting.on_game_done
    )


def run_challenge(args: argparse.Namespace, reporting: Reporting = Reporting()) -> dict[str, object]:
    challengers = [hdl_contestant(name, args.build, args.max_clocks) for name in args.challenger]
    openings = load_openings(args.openings) if args.openings else None
    if args.only_challengers:
        return run_league(
            challengers, [], among_challengers=True, jobs=args.jobs, openings=openings, reporting=reporting
        )
    names = list(args.opponent) or [REFERENCE_PREFIX + key for key in REFERENCE_OPPONENTS]
    if args.all_opponents:
        names += [REFERENCE_PREFIX + key for key in REFERENCE_OPPONENTS]
        names += [cpu.full_name for cpu in all_active_cpus()]
    unique = list(dict.fromkeys(name for name in names if name not in args.challenger))
    opponents = [contestant(name, args.build, args.max_clocks) for name in unique]
    return run_league(
        challengers,
        opponents,
        among_challengers=args.all_opponents,
        jobs=args.jobs,
        openings=openings,
        reporting=reporting,
    )


def write_results(path: Path, results: dict[str, object]) -> None:
    """結果を書く。打っている最中に読まれても書きかけが見えないよう、別の名前で書いてから置き換える。"""
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser(description="挑戦する CPU を総当たりで打たせる")
    parser.add_argument("--challenger", action="append", default=[], help="<ID>/<CPU 名>")
    parser.add_argument("--opponent", action="append", default=[], help="<ID>/<CPU 名> か ref/<名前>")
    parser.add_argument("--all-opponents", action="store_true", help="ほかの参加者の対戦に出す CPU 全員とも打つ")
    parser.add_argument("--only-challengers", action="store_true", help="挑戦する CPU どうしだけで打つ")
    parser.add_argument("--build", type=Path, default=Path("build"))
    parser.add_argument("--max-clocks", type=int, default=DEFAULT_MAX_CLOCKS)
    parser.add_argument("--round-robin", action="store_true", help="main の全員の総当たり (順位表用)")
    parser.add_argument("--jobs", type=int, default=1, help="同時に打たせる局の数")
    parser.add_argument("--openings", type=Path, help="開始局面のファイル (手元で強さを比べるとき用)")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--progress", type=Path, help="1 手ごとの進み具合を書き足すファイル (league.progress で見る)")
    parser.add_argument(
        "--think-seconds",
        type=float,
        help="CPU が考える時間の上限 (秒)。進み具合に持ち時間として出すだけで、CPU には渡さない (scripts/build.sh の THINK_CLOCKS で決める)",
    )
    parser.add_argument(
        "--previous-history",
        type=Path,
        help="前回の history.json。--round-robin で、前回の順位が高い CPU どうしの組から打つ",
    )
    parser.add_argument(
        "--report-seconds",
        type=float,
        help="この秒数ごとに、進み具合の表を標準エラーに出す (CI のログで途中の様子を見る)",
    )
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs には 1 以上の数を渡してください")
    if args.report_seconds is not None and args.report_seconds <= 0:
        parser.error("--report-seconds には 0 より大きい秒数を渡してください")

    if args.report_seconds is None:
        play(parser, args, args.progress)
        return
    # 表は進み具合のファイルから作るので、--progress が無ければ一時ファイルに書く
    with tempfile.TemporaryDirectory(prefix="league-progress-") as scratch:
        progress_path = args.progress or Path(scratch) / "progress.jsonl"
        log = ProgressLog(progress_path, args.report_seconds, github=os.environ.get("GITHUB_ACTIONS") == "true")
        log.start()
        try:
            play(parser, args, progress_path)
        finally:
            log.stop()


def play(parser: argparse.ArgumentParser, args: argparse.Namespace, progress_path: Path | None) -> None:
    """引数どおりに打たせ、結果を書く。progress_path があれば、1 手ごとの進み具合をそこに書き足す。"""
    # --progress を付けたら、--output にも 1 局終わるたびに、そこまでの結果を書く
    reporting = Reporting(
        progress=(
            ProgressWriter(
                progress_path,
                think_seconds=args.think_seconds,
                limit_seconds=args.max_clocks / CLOCK_HZ,
            )
            if progress_path
            else None
        ),
        on_game_done=(lambda results: write_results(args.output, results)) if args.progress and args.output else None,
    )
    if args.round_robin:
        if args.challenger or args.opponent or args.all_opponents or args.only_challengers:
            parser.error("--round-robin は --challenger・--opponent・--all-opponents・--only-challengers と一緒に使えません")
        if args.openings:
            parser.error("--round-robin は --openings と一緒に使えません (順位表の局は初期局面から打ちます)")
        ranks = previous_ranks(args.previous_history) if args.previous_history else None
        results = run_round_robin(args.build, args.max_clocks, args.jobs, reporting, ranks)
    elif args.previous_history:
        parser.error("--previous-history は --round-robin と一緒に使ってください")
    elif args.only_challengers and (args.opponent or args.all_opponents):
        parser.error("--only-challengers は --opponent・--all-opponents と一緒に使えません")
    elif args.only_challengers and len(args.challenger) < 2:
        parser.error("--only-challengers には --challenger を 2 つ以上付けてください")
    elif args.challenger:
        try:
            results = run_challenge(args, reporting)
        except (OpeningError, UnsupportedOpening, OSError) as error:
            raise SystemExit(f"エラー: {error}") from error
    else:
        parser.error("--challenger か --round-robin を付けてください")
    if args.output:
        write_results(args.output, results)
    else:
        sys.stdout.write(json.dumps(results, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
