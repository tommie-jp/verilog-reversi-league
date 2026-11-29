"""投稿の Verilog に、シミュレーションの外に触れる書き方がないかを確かめる。

Verilator は、システムタスク ($system・$fopen・$c など)、DPI (import "DPI-C")、
`include などで、シミュレーションの外のファイルやプログラムに触れられる。
投稿は信用できないコードなので、使ってよいものを決めておき、それ以外を断る。

- システムタスク・関数: ALLOWED_SYSTEM_TASKS だけ
- コンパイラ指示子 (`...): ALLOWED_DIRECTIVES と、渡したファイルのどれかで `define したマクロだけ
- DPI の import・export: 使えない

コメントの中は見ない。

使い方: python3 -m league.vcheck <ファイル>...
"""

from __future__ import annotations

import re
import sys
from dataclasses import dataclass
from pathlib import Path

ALLOWED_SYSTEM_TASKS = frozenset({"$signed", "$unsigned", "$clog2", "$bits", "$display", "$write", "$time"})
ALLOWED_DIRECTIVES = frozenset(
    {"define", "undef", "ifdef", "ifndef", "elsif", "else", "endif", "default_nettype", "timescale", "resetall"}
)

# マクロの名前に使われても、指示子として断る名前
RESERVED_DIRECTIVES = frozenset(
    {"include", "line", "pragma", "begin_keywords", "end_keywords", "protect", "endprotect", "verilog"}
)
RESERVED_PREFIXES = ("systemc", "verilator")

_COMMENT = re.compile(r"//[^\n]*|/\*.*?\*/", re.DOTALL)
_SYSTEM_TASK = re.compile(r"\$[A-Za-z_][A-Za-z0-9_$]*")
_DIRECTIVE = re.compile(r"`([A-Za-z_][A-Za-z0-9_]*)")
_DEFINE = re.compile(r"`define\s+([A-Za-z_][A-Za-z0-9_]*)")
_DPI = re.compile(r"\b(import|export)\s*\"DPI")


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    text: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: {self.text}"


def _strip_comments(source: str) -> str:
    # 行の番号がずれないように、コメントは同じ数の改行に置き換える
    return _COMMENT.sub(lambda m: "\n" * m.group(0).count("\n"), source)


def _is_reserved(name: str) -> bool:
    return name in RESERVED_DIRECTIVES or name.startswith(RESERVED_PREFIXES)


def defined_macros(source: str) -> set[str]:
    """`define したマクロの名前。予約された名前は含めない。"""
    return {name for name in _DEFINE.findall(_strip_comments(source)) if not _is_reserved(name)}


def check_source(path: str, source: str, defined: set[str] | None = None) -> list[Finding]:
    """defined は、ほかのファイルで `define したマクロの名前。"""
    code = _strip_comments(source)
    defined = defined_macros(source) | (defined or set())
    findings: list[Finding] = []
    for number, line in enumerate(code.splitlines(), start=1):
        for task in _SYSTEM_TASK.findall(line):
            if task not in ALLOWED_SYSTEM_TASKS:
                findings.append(Finding(path, number, f"{task} は使えません"))
        for directive in _DIRECTIVE.findall(line):
            if directive not in ALLOWED_DIRECTIVES and directive not in defined:
                findings.append(Finding(path, number, f"`{directive} は使えません"))
        if _DPI.search(line):
            findings.append(Finding(path, number, "DPI は使えません"))
    return findings


def main(argv: list[str]) -> int:
    if not argv:
        print(__doc__, file=sys.stderr)
        return 64
    sources = {name: Path(name).read_text(encoding="utf-8", errors="replace") for name in argv}
    defined = set().union(*(defined_macros(source) for source in sources.values()))
    findings: list[Finding] = []
    for name, source in sources.items():
        findings.extend(check_source(name, source, defined))
    for finding in findings:
        print(finding)
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
