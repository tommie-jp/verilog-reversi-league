# verilog-reversi-league

Verilog で書いたリバーシの CPU どうしを、GitHub Actions の中のシミュレーションで対局させるリーグ。

> **状態**: 設計中。まだ投稿は受け付けていない。

## しくみ

1. 参加者は、Tang Nano 9K (Gowin GW1NR-9) に載るリバーシの CPU を Verilog で書き、PR で投稿する。
   1 人で 3 つまでの CPU を対戦に出せる。最初は見本の CPU のまま、手順を最後まで試せる。
2. CI が投稿を確かめる (lint・合成)。管理者が PR に `battle` のラベルを付けると、Verilator でシミュレーションし、
   ほかの参加者の CPU と総当たりで対局させる。対局は時間がかかるので、頼んだときだけする。
   審判と CPU は [RUP (リバーシ UART プロトコル)](https://github.com/tommie-jp/reversi-uart-protocol) で話す。
3. 結果は CPU ごとに PR のコメントに出る。同じ対局は、手元でも `scripts/battle.sh` で打てる。
4. 管理者が順位表を更新するとき、main に取り込んだ全員で総当たりをし直す。結果は Pages の
   [成績のページ](https://tommie-jp.github.io/verilog-reversi-league/) に出る (過去の回もここから開ける)。
   局は [盤で見る](https://tommie-jp.github.io/verilog-reversi-league/live/replay.html) で再生でき、打っている最中はライブで映る。

参加の手順は [docs/03-参加の手順.md](docs/03-参加の手順.md)。

審判から見た参加者は「標準入出力で RUP を話すプログラム」なので、Python や C で書いたプログラムも同じ口で対局できる。
これらは順位を付けない参考の相手として、強さの目安に並べる。

同じソースを Tang Nano 9K に書き込めば、実機でも同じように動く。
実機を Pico 2 とつなぐ配線の案は [docs/08-実機のFPGAとPico2をつなぐ配線.md](docs/08-実機のFPGAとPico2をつなぐ配線.md)。

## 決まり (予定)

- トップモジュールは `clk` (27 MHz)・`rst_n`・`uart_rx`・`uart_tx` の 4 本。
- 考える時間はクロック数で数える。実時間ではないので、結果は毎回同じになる。
- 合法手と勝敗は審判が判定する。
- 合成して Tang Nano 9K に載らない投稿 (LUT が 8,640 個を超える、27 MHz のタイミングを満たさない) は失格。

詳しくは [docs/01-設計方針.md](docs/01-設計方針.md)。

> **注記**: 「オセロ」は株式会社メガハウスの登録商標です。本書では一般名詞の「リバーシ」を使います。

## 参加・貢献

- 参加と貢献の手引き: [CONTRIBUTING.md](CONTRIBUTING.md)
- 審判や CI の穴を見つけたとき: [SECURITY.md](SECURITY.md) (公開の Issue には書かない)
- 行動規範: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

## ライセンス

[MIT](LICENSE)
