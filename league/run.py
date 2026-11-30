"""総当たり。挑戦する CPU を、相手の全員と、黒と白を入れ替えて 2 局ずつ打たせる。

参加者の CPU は、scripts/build.sh で作った Verilator のプログラム
(<build>/<ID>/<CPU 名>/Vreversi_top) を使う。参考の相手は Python のプログラム。
同じ参加者の CPU どうしも打たせる (作り方を変えた CPU どうしの強さを比べられるように)。

使い方:
    python3 -m league.run --challenger alice/01-verilog-legal-min [--challenger alice/v2] \\
        [--opponent bob/fast ...] [--opponent ref/random ...] [--all-opponents | --only-challengers] \\
        [--build build] [--max-clocks N] [--jobs N] [--output results.json]
    python3 -m league.run --round-robin [--build build] [--max-clocks N] [--jobs N] [--output results.json]
--opponent を省くと、参考の相手の全員と打つ。--all-opponents なら、main にいる全員の対戦に出す CPU とも打ち、
挑戦する CPU どうしも打つ (同じ参加者の CPU どうしも打つ)。
--only-challengers なら、挑戦する CPU どうしだけで打つ (league.toml の [battle] opponents = "own")。
--round-robin は、main にいる全員の対戦に出す CPU どうしと、参考の相手とを、1 組 2 局ずつ打たせる (順位表用)。
--jobs を付けると、その数の局を同時に打たせる。考える時間はクロック数で数えるので、同時に打っても結果は変わらない。
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from league.entries import all_active_cpus
from league.opponents import REFERENCE_OPPONENTS
from league.referee import CLOCK_HZ, GameResult, play_game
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


def round_robin_pairs(cpus: list[Contestant], references: list[Contestant]) -> list[Pair]:
    """CPU どうしの各組と、CPU と参考の相手の各組。参考の相手どうしは打たせない。"""
    pairs: list[Pair] = []
    for i, cpu in enumerate(cpus):
        for other in cpus[i + 1 :]:
            pairs += both_colors(cpu, other)
        for reference in references:
            pairs += both_colors(cpu, reference)
    return pairs


def play_pair(pair: Pair) -> dict[str, object]:
    black, white = pair
    result = play_game(black.command, white.command, black.name, white.name)
    print(
        f"{black.name} (黒) {result.black_discs}-{result.white_discs} {white.name} (白): "
        f"{result.winner} {result.reason} {result.detail}",
        file=sys.stderr,
        flush=True,
    )
    return game_record(result)


def play_pairs(
    pairs: list[Pair], challengers: list[Contestant], everyone: list[Contestant], jobs: int = 1
) -> dict[str, object]:
    """pairs を打たせる。jobs 局を同時に打たせても、games の並びは pairs の並びのまま。"""
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        games = list(pool.map(play_pair, pairs))
    players = {c.name: c.kind for c in everyone}
    return {"version": RESULTS_VERSION, "challengers": [c.name for c in challengers], "players": players, "games": games}


def run_league(
    challengers: list[Contestant], opponents: list[Contestant], among_challengers: bool = False, jobs: int = 1
) -> dict[str, object]:
    pairs = challenge_pairs(challengers, opponents, among_challengers)
    return play_pairs(pairs, challengers, challengers + opponents, jobs)


def run_round_robin(build: Path, max_clocks: int, jobs: int = 1) -> dict[str, object]:
    cpus = [hdl_contestant(cpu.full_name, build, max_clocks) for cpu in all_active_cpus()]
    if not cpus:
        raise SystemExit("エラー: 対戦に出す CPU が 1 つもありません")
    references = [reference_contestant(REFERENCE_PREFIX + key) for key in REFERENCE_OPPONENTS]
    return play_pairs(round_robin_pairs(cpus, references), cpus, cpus + references, jobs)


def run_challenge(args: argparse.Namespace) -> dict[str, object]:
    challengers = [hdl_contestant(name, args.build, args.max_clocks) for name in args.challenger]
    if args.only_challengers:
        return run_league(challengers, [], among_challengers=True, jobs=args.jobs)
    names = list(args.opponent) or [REFERENCE_PREFIX + key for key in REFERENCE_OPPONENTS]
    if args.all_opponents:
        names += [REFERENCE_PREFIX + key for key in REFERENCE_OPPONENTS]
        names += [cpu.full_name for cpu in all_active_cpus()]
    unique = list(dict.fromkeys(name for name in names if name not in args.challenger))
    opponents = [contestant(name, args.build, args.max_clocks) for name in unique]
    return run_league(challengers, opponents, among_challengers=args.all_opponents, jobs=args.jobs)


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
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs には 1 以上の数を渡してください")

    if args.round_robin:
        if args.challenger or args.opponent or args.all_opponents or args.only_challengers:
            parser.error("--round-robin は --challenger・--opponent・--all-opponents・--only-challengers と一緒に使えません")
        results = run_round_robin(args.build, args.max_clocks, args.jobs)
    elif args.only_challengers and (args.opponent or args.all_opponents):
        parser.error("--only-challengers は --opponent・--all-opponents と一緒に使えません")
    elif args.only_challengers and len(args.challenger) < 2:
        parser.error("--only-challengers には --challenger を 2 つ以上付けてください")
    elif args.challenger:
        results = run_challenge(args)
    else:
        parser.error("--challenger か --round-robin を付けてください")
    text = json.dumps(results, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)


if __name__ == "__main__":
    main()
