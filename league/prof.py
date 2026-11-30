"""プロファイルの集計。考える時間を、どこで使ったかの表にする。

テストベンチ (harness/harness.cpp を RUP_PROFILE 付きでコンパイルしたもの) は、考える時間の
1 クロックごとに DUT の中の信号を 1 つ読み、「値 (16 進) クロック数」の行をファイルに書き足す。
これを読んで、クロック数の多い順に並べる。

- ELF を渡すと、値をプログラムカウンタとして読み、addr2line で関数と行に直す
  (gcc に -g を付けてコンパイルした ELF が要る。インライン展開された関数は、展開される前の関数に数える)
- ELF が無ければ、値ごとに並べる (状態機械の状態の番号など)

使い方:
    python3 -m league.prof <記録のファイル> [--elf firmware.elf] [--top 行数]
addr2line は環境変数 CROSS (既定は riscv64-unknown-elf-) を頭に付けて探す。
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from league.referee import CLOCK_HZ

DEFAULT_CROSS = "riscv64-unknown-elf-"
DEFAULT_TOP = 15
MAX_VALUE = 0xFFFF_FFFF
UNKNOWN = "??"
US_PER_S = 1_000_000


@dataclass(frozen=True)
class Place:
    function: str
    line: str  # "main.c:105"。分からなければ "??"


def read_samples(text: str) -> Counter[int]:
    """「値 (16 進) クロック数」の行を読み、値ごとのクロック数を足し合わせる。"""
    samples: Counter[int] = Counter()
    for number, line in enumerate(text.splitlines(), start=1):
        fields = line.split()
        try:
            value, clocks = int(fields[0], 16), int(fields[1])
        except (IndexError, ValueError) as error:
            raise ValueError(f"{number} 行目が「値 クロック数」の形でない: {line!r}") from error
        if len(fields) != 2 or not 0 <= value <= MAX_VALUE or clocks < 0:
            raise ValueError(f"{number} 行目が「値 クロック数」の形でない: {line!r}")
        samples[value] += clocks
    return samples


def parse_addr2line(output: str) -> dict[int, Place]:
    """addr2line -a -f -i の出力を読む。

    アドレスごとに「0x...」の行、続けて (関数, ファイル:行) の組が並ぶ。
    インライン展開があると組がいくつか並び、最初の組が一番内側の関数。
    """
    places: dict[int, Place] = {}
    lines = output.splitlines()
    index = 0
    while index < len(lines):
        address = int(lines[index], 16)
        function = lines[index + 1] if index + 1 < len(lines) else UNKNOWN
        where = lines[index + 2] if index + 2 < len(lines) else UNKNOWN
        places[address] = Place(function, _short_line(where))
        index += 1
        while index < len(lines) and not lines[index].startswith("0x"):
            index += 1
    return places


def _short_line(where: str) -> str:
    """「/dir/main.c:105 (discriminator 2)」を「main.c:105」にする。"""
    path, _, rest = where.split(" ")[0].rpartition(":")
    if not path or rest in ("?", "0"):
        return UNKNOWN
    return f"{Path(path).name}:{rest}"


def resolve(addresses: list[int], elf: Path, cross: str) -> dict[int, Place]:
    tool = shutil.which(f"{cross}addr2line")
    if tool is None:
        raise SystemExit(f"エラー: {cross}addr2line が見つかりません (Ubuntu なら apt の binutils-riscv64-unknown-elf)")
    if not addresses:
        return {}
    command = [tool, "-a", "-f", "-i", "-e", str(elf), *(f"0x{address:x}" for address in addresses)]
    done = subprocess.run(command, capture_output=True, text=True, check=False)
    if done.returncode != 0:
        raise SystemExit(f"エラー: addr2line が失敗しました: {done.stderr.strip()}")
    return parse_addr2line(done.stdout)


def by_function(samples: Counter[int], places: dict[int, Place]) -> Counter[str]:
    totals: Counter[str] = Counter()
    for address, clocks in samples.items():
        totals[places[address].function if address in places else UNKNOWN] += clocks
    return totals


def by_line(samples: Counter[int], places: dict[int, Place]) -> Counter[str]:
    totals: Counter[str] = Counter()
    for address, clocks in samples.items():
        place = places.get(address, Place(UNKNOWN, UNKNOWN))
        where = f"0x{address:x}" if place.line == UNKNOWN else place.line
        totals[f"{where} ({place.function})"] += clocks
    return totals


def by_value(samples: Counter[int]) -> Counter[str]:
    return Counter({f"0x{value:x} ({value})": clocks for value, clocks in samples.items()})


def table(title: str, totals: Counter[str], label: str, top: int | None = None) -> str:
    """クロック数の多い順の表。同じクロック数なら名前の順。top を付けると、上からその行数だけ。"""
    whole = sum(totals.values())
    rows = sorted(totals.items(), key=lambda item: (-item[1], item[0]))
    shown = rows if top is None else rows[:top]
    lines = [title, f"{'%':>6}  {'クロック':>8}  {label}"]
    lines += [f"{100 * clocks / whole:6.1f}  {clocks:12,}  {name}" for name, clocks in shown]
    if len(shown) < len(rows):
        rest = sum(clocks for _, clocks in rows[len(shown) :])
        lines.append(f"{100 * rest / whole:6.1f}  {rest:12,}  (ほか {len(rows) - len(shown)} 行)")
    return "\n".join(lines)


def report(samples: Counter[int], places: dict[int, Place] | None, top: int) -> str:
    whole = sum(samples.values())
    if whole == 0:
        return "考える時間の記録がありません"
    head = f"考える時間の合計: {whole:,} クロック ({whole * US_PER_S / CLOCK_HZ:,.0f} µs)"
    if places is None:
        return "\n\n".join([head, table("値ごと", by_value(samples), "値", top)])
    return "\n\n".join(
        [
            head,
            table("関数ごと", by_function(samples, places), "関数"),
            table(f"行ごと (上位 {top})", by_line(samples, places), "場所", top),
        ]
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="考える時間を、どこで使ったかの表にする")
    parser.add_argument("samples", type=Path, help="テストベンチが書いた記録のファイル")
    parser.add_argument("--elf", type=Path, help="値をプログラムカウンタとして読むときの ELF (-g 付き)")
    parser.add_argument("--top", type=int, default=DEFAULT_TOP, help="行ごと・値ごとの表に出す行数")
    args = parser.parse_args()
    if args.top <= 0:
        raise SystemExit("エラー: --top には正の整数を渡してください")
    try:
        samples = read_samples(args.samples.read_text(encoding="ascii"))
    except (OSError, ValueError) as error:
        raise SystemExit(f"エラー: {args.samples} を読めません: {error}") from error
    places = None
    if args.elf is not None:
        if not args.elf.is_file():
            raise SystemExit(f"エラー: {args.elf} がありません")
        places = resolve(sorted(samples), args.elf, os.environ.get("CROSS", DEFAULT_CROSS))
    sys.stdout.write(report(samples, places, args.top) + "\n")


if __name__ == "__main__":
    main()
