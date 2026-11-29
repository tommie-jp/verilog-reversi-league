# highest (試験用の相手)

合法手のうち、マスの番号が一番大きい手を打つ。マスの番号は `row * 8 + col` で、a1 = 0、h8 = 63。

見本の CPU ([examples/01-verilog-legal-min/](../../../examples/01-verilog-legal-min/)) を写し、手の選び方だけを変えた。
見本の CPU (一番小さい番号) と違う手を打つので、Verilog どうしの対戦を試すのに使う。

| ファイル | すること |
| --- | --- |
| [src/reversi_top.v](src/reversi_top.v) | 行の受け取り、盤、合法手の探索、行の送り出し。手の選び方は `highest_index` |
| [src/uart_rx.v](src/uart_rx.v) | UART の受信器 (115200 bps、8N1) |
| [src/uart_tx.v](src/uart_tx.v) | UART の送信器 (115200 bps、8N1) |
