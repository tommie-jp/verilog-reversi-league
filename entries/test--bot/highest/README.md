# highest (試験用の相手)

合法手のうち、マスの番号が一番大きい手を打つ。マスの番号は `row * 8 + col` で、a1 = 0、h8 = 63。

見本の CPU ([examples/01-verilog-legal-min/](../../../examples/01-verilog-legal-min/)) を写し、手の選び方だけを変えた。
見本の CPU (一番小さい番号) と違う手を打つので、Verilog どうしの対戦を試すのに使う。
