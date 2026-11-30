# 02-darkriscv-legal-min (C で書いたプログラムを動かす CPU)

RISC-V のコア [DarkRISC-V](https://github.com/darklife/darkriscv) を載せ、その上で C のプログラムを動かす。
プログラムは、合法手のうちマスの番号が一番小さい手を打つ。マスの番号は `row * 8 + col` で、a1 = 0、h1 = 7、h8 = 63。

選ぶ手は見本の `01-verilog-legal-min` と同じなので、同じ相手と打てば棋譜も同じになる。
違うのは作り方で、`01-verilog-legal-min` は盤も探索も回路で書き、こちらは C で書いて gcc でコンパイルする。
盤は周りを壁で囲んだ 10 x 10 の配列で持ち、隣のマスを添え字の足し算だけでたどる (盤の外の判定が要らない)。

- コアは RV32I (掛け算・割り算の命令なし)、パイプラインは 3 段
- プログラムは 1,700 バイト。4 KB の ROM に入れ、変数とスタックは 1 KB の RAM に置く
- 参考の相手 `ref/greedy` と打つと、1 手の考える時間は長い手で約 2,000 クロック (0.07 ms)。どこで時間を使ったかは `scripts/profile.sh` で見られる (制限時間は 1 分 = 16.2 億クロック)
- Tang Nano 9K (GW1NR-9) 向けに合成すると、LUT は Yosys 0.33 で約 4,700 個、CI の Yosys 0.52 で約 1,800 個 (8,640 個のうち)、ブロック RAM は 6 個 (26 個のうち)

## ファイル

| ファイル | すること |
| --- | --- |
| `src/reversi_top.v` | コア・ROM・RAM・UART をつなぐ。メモリの地図もここ |
| `src/darkriscv.v` | DarkRISC-V のコア (下の「DarkRISC-V について」を参照) |
| `src/rom.v` | プログラムの入った ROM。`fw/` で `make` して作る。手では書き換えない |
| `src/ram.v` | 変数とスタックを置く RAM |
| `src/sync_fifo.v` | 受信したバイトをためる FIFO (32 バイト) |
| `src/uart_rx.v`・`src/uart_tx.v` | UART の受信器と送信器 (`01-verilog-legal-min` と同じ) |
| `fw/main.c` | リバーシのプログラム。行の受け取り、盤、合法手の探索、行の送り出し |
| `fw/start.S` | リセットのあと最初に動くところ。スタックと変数を用意して `main` を呼ぶ |
| `fw/link.ld` | プログラムと変数を置くアドレス |
| `fw/mkrom.py` | コンパイルした結果を `src/rom.v` にする |

## メモリの地図

| アドレス | 中身 |
| --- | --- |
| `0x0000_0000` | ROM (4 KB)。プログラムと定数 |
| `0x1000_0000` | RAM (1 KB)。変数とスタック |
| `0x2000_0000` | UART のデータ。読むと受信した 1 バイト、書くと 1 バイト送る |
| `0x2000_0004` | UART の状態。ビット 0 = 受信したバイトがある、ビット 1 = 送信中 |

## プログラムを書き換える

`fw/main.c` を直したら、`fw/` で `make` して `src/rom.v` を作り直す。対戦で動くのは `src/rom.v` なので、作り直しを忘れると直す前のプログラムのまま打つ。

```bash
sudo apt install gcc-riscv64-unknown-elf   # 最初の 1 回だけ (Ubuntu の場合)
cd fw
make
```

強くするなら、`fw/main.c` の `think_and_reply()` の、最初に見つけた合法手を打つところを変えるのが手始めになる。

- リーグの決まりで `$readmemh` と `` `include `` は使えない。そのため、プログラムは `rom.v` の中に代入の並びとして書いてある。
- 標準ライブラリは無い。掛け算・割り算・64 ビットの計算は、gcc が標準ライブラリの関数を呼ぶ形にするので使えない (リンクでエラーになる)。
- ROM が 4 KB で足りなくなったら、`fw/link.ld` の `LENGTH` と `fw/mkrom.py` の `ROM_ADDRESS_BITS` を合わせて大きくする。
  RAM は `fw/link.ld` の `LENGTH` と `src/reversi_top.v` の `RAM_AW`。

## 受信の FIFO

審判は、返事の要らない行のあと、すぐ次の行を送ってくる。プログラムが前の行を処理している間に届いたバイトを取りこぼさないよう、
UART の受信器の後ろに FIFO (`src/sync_fifo.v`) を置いている。

`sync_fifo.v` は UART と関係のない部品なので、ほかの所でも使える (幅と深さはパラメータ)。

## DarkRISC-V について

`src/darkriscv.v` は、[darklife/darkriscv](https://github.com/darklife/darkriscv) の `rtl/darkriscv.v`
(コミット `db801bd`) を、リーグの決まりに合わせて次のように変えたもの。ライセンスは BSD 3-Clause で、著作権の表示はファイルの先頭にある。

- 設定を RV32I・3 段のパイプラインに固定した (元は `` `include "../rtl/config.vh" `` で読む)
- 使わない設定の `` `ifdef `` の枝を取り除いた (シミュレーション用の `$finish`・`$stop` を含む)
- `XRES`・`HLT2`・`IDATA2`・`FLUSH` の初期値を、宣言から `initial` の文に移した (新しい Verilator が元の書き方に警告を出すため)
- Verilator の書き方の警告を、このファイルの中だけ止めた
