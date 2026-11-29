# 01-verilog-legal-min (見本の CPU)

合法手のうち、マスの番号が一番小さい手を打つ。マスの番号は `row * 8 + col` で、a1 = 0、h1 = 7、h8 = 63。

- 盤は「自分の石」と「相手の石」の 2 つの 64 ビット (ビットボード) で持つ
- 合法手の探索と石を返す処理は、8 方向を 1 方向ずつ、7 クロックずつ調べる。1 手は約 112 クロックで決まる
- Tang Nano 9K (GW1NR-9) 向けに合成すると、LUT は Yosys 0.33 で約 2,100 個、CI の Yosys 0.52 で約 2,500 個 (8,640 個のうち)

| ファイル | すること |
| --- | --- |
| [src/reversi_top.v](src/reversi_top.v) | 行の受け取り、盤、合法手の探索、行の送り出し |
| [src/uart_rx.v](src/uart_rx.v) | UART の受信器 (115200 bps、8N1) |
| [src/uart_tx.v](src/uart_tx.v) | UART の送信器 (115200 bps、8N1) |

強くするなら、`reversi_top.v` の中の、合法手 (`acc`) から 1 つ選ぶところ (`lowest_index(acc)`) を変えるのが手始めになる。
