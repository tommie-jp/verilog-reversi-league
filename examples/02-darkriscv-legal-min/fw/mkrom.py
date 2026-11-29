#!/usr/bin/env python3
"""プログラムのバイナリ (objcopy -O binary の出力) を、Verilog の ROM (rom.v) にする。

リーグの決まりで $readmemh は使えないので、中身は initial の中の代入として書く。

使い方: python3 mkrom.py <firmware.bin> <rom.v> [<コンパイラの版>]
    コンパイラの版を渡すと、rom.v の頭のコメントに残す (版が違うと、同じ C からでも中身が変わるため)。
"""

from __future__ import annotations

import sys
from pathlib import Path

WORD_BYTES = 4
ROM_ADDRESS_BITS = 10  # 語の数は 2 の 10 乗 = 1,024 語 (4 KB)。link.ld の ROM の LENGTH と合わせる
ROM_WORDS = 1 << ROM_ADDRESS_BITS
MAX_COMPILER_CHARS = 100
UNKNOWN_COMPILER = "unknown"

HEADER = """\
// プログラムの入った ROM。fw/ で make して作ったファイルなので、手で書き換えない。
// コンパイラ: {compiler}
// 命令用とデータ用の 2 つの口があり、どちらも読み出しは 1 クロック遅れて出る。
`default_nettype none

module rom (
    input  wire        clk,
    input  wire [31:0] iaddr,   // 命令のアドレス (バイト単位)
    output reg  [31:0] idata,
    input  wire [31:0] daddr,   // データのアドレス (バイト単位)
    output reg  [31:0] ddata
);
    localparam integer AW = {address_bits};  // 語の数は 2 の AW 乗

    // rom_style = "block" は、LUT ではなくブロック RAM に載せるための指定
    (* rom_style = "block", ram_style = "block" *) reg [31:0] mem [0:(1 << AW) - 1];

    // アドレスのうち、使わないビット
    wire unused = &{{1'b0, iaddr[31:AW+2], iaddr[1:0], daddr[31:AW+2], daddr[1:0]}};

    always @(posedge clk) begin
        idata <= mem[iaddr[AW+1:2]];
        ddata <= mem[daddr[AW+1:2]];
    end

    // {used} 語を使っている (残りは 0)
    initial begin
"""

FOOTER = """\
    end
endmodule

`default_nettype wire
"""


def words_from(binary: bytes) -> list[int]:
    """バイトの並びを、リトルエンディアンの 32 ビットの語の並びにする。端数は 0 で埋める。"""
    padded = binary + b"\0" * (-len(binary) % WORD_BYTES)
    return [int.from_bytes(padded[i : i + WORD_BYTES], "little") for i in range(0, len(padded), WORD_BYTES)]


def one_line(text: str) -> str:
    """コメントの 1 行に入れられる形にする (表示できる ASCII だけを残し、長さを切る)。"""
    cleaned = "".join(ch for ch in text if " " <= ch <= "~").strip()
    return cleaned[:MAX_COMPILER_CHARS] or UNKNOWN_COMPILER


def render(words: list[int], compiler: str = UNKNOWN_COMPILER) -> str:
    if len(words) > ROM_WORDS:
        raise ValueError(f"プログラムが {len(words)} 語あり、ROM の {ROM_WORDS} 語に入りません")
    filled = words + [0] * (ROM_WORDS - len(words))
    body = "".join(f"        mem[{index}] = 32'h{word:08x};\n" for index, word in enumerate(filled))
    header = HEADER.format(address_bits=ROM_ADDRESS_BITS, used=len(words), compiler=one_line(compiler))
    return header + body + FOOTER


def main(argv: list[str]) -> int:
    if len(argv) not in (3, 4):
        print(__doc__, file=sys.stderr)
        return 64
    compiler = argv[3] if len(argv) == 4 else UNKNOWN_COMPILER
    try:
        text = render(words_from(Path(argv[1]).read_bytes()), compiler)
    except (OSError, ValueError) as error:
        print(f"エラー: {error}", file=sys.stderr)
        return 1
    Path(argv[2]).write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
