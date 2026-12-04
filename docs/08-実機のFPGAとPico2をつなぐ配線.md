# 実機の FPGA と Pico 2 をつなぐ配線

作成日: 2026-12-05

Tang Nano 9K に書き込んだ CPU を、Raspberry Pi Pico 2 と UART でつなぐ配線の手引き。
対局のときは Pico 2 が、FPGA と審判の間で RUP の行を中継する想定でいる。

> **状態**: 案の段階。**この配線は、まだ実機で組んで確かめていない。** Pico 2 のプログラムも、このリポジトリにはまだない。
> 参加に実機は要らない。リーグの対局は、GitHub Actions の中のシミュレーションで行う。

## 結論

- FPGA と Pico 2 の間に、デジタルアイソレータ **ISO7721** を 1 個入れる。信号だけを通し、**電源と GND は左右で切り離す**。
- Tang Nano 9K では、`uart_rx` を **25 番**、`uart_tx` を **26 番** に割り当てる。
- 見本でよく使われる 17・18 番は、基板の上の USB シリアルにつながっていて、端のピンに出ていない。この配線には使えない。
- 79〜86 番は 1.8 V のピンなので、ISO7721 につながない。

## なぜアイソレータを入れるか

いろいろな人の FPGA を 1 台の Pico 2 につなぎ替えると、配線やピンの割り当ての間違いが起きる。
アイソレータがあれば、間違いの影響が Pico 2 とその先の PC に届きにくい。

ISO7721 は 2 チャネルのデジタルアイソレータで、次の点が UART に合う。

| 欲しいこと | ISO7721 |
| --- | --- |
| 行きと帰りの 2 本を 1 個で通す | 2 チャネルが逆向き (INA → OUTA、INB → OUTB) |
| 電圧の違う FPGA ボードもつなぐ | 左右の電源は別々で、それぞれ 2.25〜5.5 V |
| 115200 bps に十分な速さ | 最大 100 Mbps |
| FPGA の電源が切れても Pico 2 が誤動作しない | 入力側の電源が切れると出力は H。UART の休みの状態と同じ |

**型番の末尾に F が付く品 (ISO7721F) は使わない。** 入力側の電源が切れたとき、出力が L になる。

## 用意するもの

| 部品 | 数 | 備考 |
| --- | --- | --- |
| Tang Nano 9K | 1 | 端のピンヘッダを半田付けしておく |
| Raspberry Pi Pico 2 | 1 | 同上 |
| ISO7721 (D パッケージ、SOIC-8) | 1 | 末尾に F の付かない品 |
| SOIC-8 → DIP8 の変換基板 | 1 | ISO7721 を載せて、ブレッドボードに挿す |
| 抵抗 1 kΩ | 2 | R1・R2 |
| 積層セラミックコンデンサ 0.1 µF | 2 | C1・C2。ISO7721 の電源ピンのすぐそばに置く |
| ブレッドボード (400 穴) とジャンパ線 | 1 式 | |
| USB 充電器かモバイルバッテリー | 1 | FPGA の電源。Pico 2 をつなぐ PC とは別にする |

## つなぎ方

| Tang Nano 9K | ISO7721 の FPGA 側 | ISO7721 の Pico 2 側 | Pico 2 |
| --- | --- | --- | --- |
| 3V3 | VCC1 (PIN 1) | VCC2 (PIN 8) | 3V3 (PIN 36) |
| 25 番 (`uart_rx`) | R1 を通して OUTA (PIN 2) | INA (PIN 7) | GP16 (PIN 21、UART0 TX) |
| 26 番 (`uart_tx`) | R2 を通して INB (PIN 3) | OUTB (PIN 6) | GP17 (PIN 22、UART0 RX) |
| GND | GND1 (PIN 4) | GND2 (PIN 5) | GND (PIN 38) |

表の左半分と右半分は、ISO7721 の中の信号を除いて、どこでもつながない。

### 回路図

![回路図。Tang Nano 9K と Pico 2 の UART を ISO7721 で切り離す](images/08-uart-isolator-circuit.svg)

- 図の `RX25`・`TX26` は、`uart_rx` を 25 番、`uart_tx` を 26 番に割り当てたという意味
- `GNDF` は FPGA 側の GND。右の GND とは別のもの
- R1 は、FPGA が 25 番を誤って出力にしたときの保護。ISO7721 の出力とぶつかっても、電流は 3.3 V ÷ 1 kΩ = 3.3 mA で済む
- R2 は、VCC1 の線だけが抜けたまま FPGA が H を出したときなどに、ISO7721 の入力へ流れ込む電流を抑える

### ブレッドボードの配線

![ブレッドボードの実体配線図。溝を境に、上が Pico 2 側、下が FPGA 側](images/08-uart-isolator-breadboard.svg)

- 上のレールは Pico 2 の電源、下のレールは FPGA の電源。**上下のレールを線でつながない**。上下をつなぐ普通の使い方とは逆なので、間違えやすい
- Pico 2 の下側の GND ピン (3・8・13・18 番) も、下のレールにつながない
- 変換基板は、1 番ピンの印を左下に合わせて挿す (図は、ピンの名前が見えるように DIP8 の形で描いた)
- 図の Tang Nano 9K のピンの並びは、線が交わらないように入れ替えてある。実物では、基板に印刷された番号を見てつなぐ

## Tang Nano 9K のピンの割り当て

制約ファイル (`.cst`) の例。`clk`・`rst_n` は基板の上の発振器とボタン、`uart_rx`・`uart_tx` が上の配線。

```text
IO_LOC  "clk" 52;
IO_PORT "clk" IO_TYPE=LVCMOS33 PULL_MODE=UP;
IO_LOC  "rst_n" 3;
IO_PORT "rst_n" IO_TYPE=LVCMOS18 PULL_MODE=UP;
IO_LOC  "uart_rx" 25;
IO_PORT "uart_rx" IO_TYPE=LVCMOS33 PULL_MODE=UP;
IO_LOC  "uart_tx" 26;
IO_PORT "uart_tx" IO_TYPE=LVCMOS33;
```

この例は、公開されている見本のピンの設定を組み合わせたもので、配置配線と書き込みはまだ試していない。

| ピン | 使えるか | 理由 |
| --- | --- | --- |
| 25〜30 番 | 使える | 3.3 V。基板の上の部品につながっていない |
| 17・18 番 | 使えない | 基板の上の USB シリアル用。端のピンに出ていない |
| 79〜86 番 | 使わない | 1.8 V。ISO7721 の電源の下限 (2.25 V) に届かず、3.3 V の信号も入れられない |

ほかの FPGA ボードでは、VCC1 に FPGA の信号と同じ電圧 (2.25〜5.5 V) を入れる。

## 組む前の注意

- **FPGA と Pico 2 を、同じ PC の USB につながない。** PC の中で GND がつながり、切り離した意味がなくなる。
  CPU は先に FPGA のフラッシュメモリに書き込んでおき、対局のときは充電器かモバイルバッテリーで動かす。
- 測定器の GND を、左右の両方に同時につながない。片側ずつ測る。
- この配線は、低い電圧の機器どうしを守るためのもの。**感電を防ぐ絶縁としては使えない**。コンセントの電圧がかかる回路には使わない。
- アイソレータが守るのは電気だけ。長すぎる行や無応答は、Pico 2 のプログラムで行の長さの上限と時間切れを設けて扱う。

## 確かめ方

1. 電源を入れる前に、テスターの抵抗レンジで、上の − レールと下の − レールの間が導通していないことを見る。
2. FPGA の電源を切ったまま Pico 2 だけを動かし、GP17 が約 3.3 V (H) であることを見る。
3. FPGA の電源を入れ、Pico 2 から RUP の `PI` を送って `+PI` が返ることを見る。

3 は、Pico 2 に MicroPython を入れて、次のように確かめられる (実機では未確認)。RUP の行末は CR+LF。

```python
from machine import UART, Pin
import time

uart = UART(0, baudrate=115200, tx=Pin(16), rx=Pin(17))
uart.read()             # 届いていた分を捨てる
uart.write(b"PI\r\n")
time.sleep_ms(100)
print(uart.read())      # b'+PI\r\n' なら通じている。None なら何も届いていない
```

## 図の元のデータ

2 枚の図は [tommie-fence](https://github.com/tommie-jp/tommie-fence) で描いた。
[playground](https://tommie-jp.github.io/tommie-fence/) に貼ると、ブラウザで直せる。

<details>
<summary>回路図</summary>

```circuit
# 回路図 (tommie-fence の circuit フェンス)
title: 図1 Tang Nano 9K と Pico 2 の UART を ISO7721 で切り離す
parts:
  M1:
    type: device
    at: 2,4
    label: Tang Nano 9K
    pins: [3V3, RX25, TX26, GND]
    turn: mirror
  C1: capacitor 5.5,1.5 5.5,2.8 0.1u
  GNDF: port 5.5,2.8
  R1: resistor 4,3.5 6,3.5 1k
  R2: resistor 4,4.75 6,4.75 1k
  GNDF: port 5.5,6
  U1: dip8 9,4 ISO7721
  C2: capacitor 12,1.5 12,2.8 0.1u
  G1: ground 12,2.8
  G2: ground 12,6
  U2:
    type: device
    at: 15,4
    label: Pico 2
    pins: [3V3, GP16, GP17, GND]
wires:
  - M1.3V3 -- 3.25,3.75 -- 3.25,1.5 -- 5.5,1.5 -- 7.5,1.5 -- 7.5,3.75 -- U1.VCC1
  - M1.RX25 -- 3.5,4 -- 3.5,3.5 -- 4,3.5
  - 6,3.5 -- 7,3.5 -- 7,4 -- U1.OUTA
  - M1.TX26 -- 3.5,4.25 -- 3.5,4.75 -- 4,4.75
  - 6,4.75 -- 7,4.75 -- 7,4.25 -- U1.INB
  - M1.GND -- 3.25,4.5 -- 3.25,6 -- 5.5,6 -- 7.5,6 -- 7.5,4.5 -- U1.GND1
  - U1.VCC2 -- 10.5,3.75 -- 10.5,1.5 -- 12,1.5 -- 13.5,1.5 -- 13.5,3.75 -- U2.3V3
  - U1.INA -- U2.GP16
  - U1.OUTB -- U2.GP17
  - U1.GND2 -- 10.5,4.5 -- 10.5,6 -- 12,6 -- 13.5,6 -- 13.5,4.5 -- U2.GND
notes:
  - line 9,1 9,3.1 red
  - line 9,5.1 9,6.6 red
  - text 8.8,1.2 right red bold: FPGA 側
  - text 9.2,1.2 left red bold: Pico 2 側
  - text 12,3.8 blue small center: Pico の送信 (UART0 TX)
  - text 12,4.5 blue small center: Pico の受信 (UART0 RX)
  - text 9,6.9 red center: GNDF と右の GND はどこでもつながない
style:
  pitch: 1.6
```

</details>

<details>
<summary>ブレッドボードの配線</summary>

```breadboard
# ブレッドボードの実体配線図 (tommie-fence の breadboard フェンス)
title: 図2 溝を境に、上が Pico 2 側・下が FPGA 側
board: half
parts:
  MCU: pico2 @ i1 use=GP16:UART0_TX,GP17:UART0_RX
  USB:
    type: usb-cable
    from: MCU.USB
    size: small
  U1: dip8 @ e24 ISO7721
  C2: capacitor/ceramic d24 d27 0.1u cap=right
  C1: capacitor/ceramic g24 g27 0.1u cap=right
  R1: resistor h25 h21 1k
  R2: resistor h26 h30 1k
  FPGA:
    type: device
    at: bottom
    label: Tang Nano 9K (別電源)
    pins: [RX25, 3V3, GND, TX26]
wires:
  - a5 -- +t5 red
  - a3 -- -t3 black
  - +t24 -- a24 red
  - -t27 -- a27 black
  - c20 -- c25 yellow
  - b19 -- b26 green
  - +b24 -- j24 red
  - -b27 -- j27 black
  - FPGA.3V3 -- +b23 red
  - FPGA.GND -- -b28 black
  - FPGA.RX25 -- j21 yellow
  - FPGA.TX26 -- j30 green
notes:
  - text +t7 blue bold: Pico 2 の 3.3 V と GND
  - text -b2 red bold: FPGA の 3.3 V と GND (上のレールとつながない)
```

</details>

## 出典

- [TI ISO7720・ISO7721 データシート (SLLSEP3G)](https://www.ti.com/lit/ds/symlink/iso7721.pdf) — ピン配置 (Figure 5-4)、絶対最大定格 (6.1)、推奨動作条件 (6.3)、電源断のときの出力 (Table 8-2)
- [Sipeed Tang Nano 9K](https://wiki.sipeed.com/hardware/en/tang/Tang-Nano-9K/Nano-9K.html) — 端のピンの番号と電圧 (Pinmap)
- [Sipeed の UART の見本](https://github.com/sipeed/TangNano-9K-example/blob/main/uart/src/top.cst)・[Apicula の制約ファイル](https://github.com/YosysHQ/apicula/blob/master/examples/tangnano9k.cst) — `clk`・ボタン・USB シリアルのピンと電圧の設定
- [RUP (リバーシ UART プロトコル)](https://github.com/tommie-jp/reversi-uart-protocol) — `PI` と行末の決まり
