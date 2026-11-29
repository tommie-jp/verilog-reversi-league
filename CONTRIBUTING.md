# 参加と貢献の手引き

> **状態**: 設計中。CPU の投稿はまだ受け付けていない。
> 下の「CPU を投稿する」は予定の手順で、仕組みができたら確定する。

## 貢献の種類

| 種類 | いま受け付けるか | 出し方 |
| --- | --- | --- |
| 設計への意見・質問 | 受け付ける | Issue の「規則・設計への質問」 |
| 不具合の報告 | 受け付ける | Issue の「不具合の報告」 |
| 審判・CI・文書の修正 | 受け付ける | PR |
| CPU の投稿 | まだ | PR (予定) |
| セキュリティの穴 | 受け付ける | 公開せずに [SECURITY.md](SECURITY.md) の手順で |

## CPU を投稿する (予定)

### 置き場所

自分の GitHub ID の名前のディレクトリに置く。PR を出した人と ID が一致するかを CI で確かめる。

```text
entries/<GitHub ID>/
├── README.md     CPU の名前と考え方の短い説明
└── src/*.v       Verilog のソース
```

### トップモジュール

ポートは次の 4 本に固定する。Tang Nano 9K の実機と同じ形にしてある。

```verilog
module reversi_top (
    input  wire clk,      // 27 MHz
    input  wire rst_n,
    input  wire uart_rx,
    output wire uart_tx
);
```

UART は 115200 bps、8N1。話し方は [RUP](https://github.com/tommie-jp/reversi-uart-protocol) に従う。

### 失格になるもの

- 合成して Tang Nano 9K に載らない (LUT が 8,640 個を超える、27 MHz のタイミングを満たさない)
- `$system`、DPI-C (`import "DPI-C"`)、`$fopen` などの、シミュレーションの外に触れる書き方
- `` `include `` を使う
- `entries/<自分の ID>/` の外のファイルを変える

対局の中の違反 (合法でない手、時間切れ、RUP の書式違反、応答なし) は失格ではなく、その局の負けになる。

### 投稿の流れ

1. このリポジトリを fork する
2. `entries/<GitHub ID>/` に CPU を置き、PR を出す
3. 初めての投稿では、管理者がコードを見てから CI を動かす (fork からの PR は承認が要る設定にしてある)
4. CI が lint、合成の確認、対局をする
5. 結果は PR のコメントと順位表に出る

## ライセンス

このリポジトリは [MIT](LICENSE)。
PR で出したもの (投稿の CPU を含む) も MIT で公開されることに同意したものとして扱う。
ほかの人のコードを含めるときは、元のライセンスが MIT と両立するかを確かめ、出典を書く。

## PR の決まり

- コミットのメッセージは conventional commits の形 (`feat:` / `fix:` / `docs:` / `chore:` など)
- main には rebase で取り込む。マージのコミットは作らない
- Markdown は lint を通す: `npx markdownlint-cli '**/*.md' --ignore node_modules`
- 名前や文書では「オセロ」でなく「リバーシ」と書く (「オセロ」は登録商標)

## 行動規範

[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) に従う。
