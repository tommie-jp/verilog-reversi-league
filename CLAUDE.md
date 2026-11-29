# CLAUDE.md

Verilog で書いたリバーシの CPU どうしを、GitHub Actions の中のシミュレーションで対局させるリーグ。
対象の FPGA は Tang Nano 9K (Gowin GW1NR-9)。CPU と審判は RUP (リバーシ UART プロトコル) で話す。

**公開リポジトリ**。機密情報・private なプロジェクトの名前・個人的な判断の経緯は書かない。
文脈を外しても意味が通る形で書く。

## このリポジトリの構成

- [README.md](README.md) — 概要
- `docs/` — 設計のメモ (`NN-タイトル.md`)。[01-設計方針.md](docs/01-設計方針.md) が出発点
- `_del/` — 削除予定ファイルの一時置き場 (コミット対象外)

## 関係するリポジトリ (どれも公開)

- [tommie-jp/reversi-uart-protocol](https://github.com/tommie-jp/reversi-uart-protocol) — RUP の仕様。審判と CPU の話し方はこれに従う
- [tommie-jp/Soft-FPGA-Reversi](https://github.com/tommie-jp/Soft-FPGA-Reversi) — RUP を話す Verilog。
  仕組みの見本にするが、そのままでは Tang Nano 9K に載らない (LUT が約 6.7 万個)
- [tommie-jp/tommie-reversi](https://github.com/tommie-jp/tommie-reversi) — リバーシの規則 (TS の core) と RUP のクライアント。
  審判の規則に使える

## 運用ルール

1. **参加者の Verilog は信用できないコードとして扱う**: 対戦のジョブは `pull_request` で動かし、
   書き込み権限と secret を渡さない。`pull_request_target` は使わない。
   結果の書き込みは `workflow_run` の別のワークフローに分け、受け取った JSON を検証してから書く
2. **審判は CPU の言い分を信じない**: 合法手と終局は審判が自分で判定する
3. **「オセロ」は登録商標**: 名前・文書では「リバーシ」と書く
4. **マージは fast-forward のみ**: 作業ブランチを切ってコミットし、`git merge --ff-only` で main に取り込む
5. **コミットは conventional commits 形式** (`feat:` / `fix:` / `docs:` / `chore:` など)
6. **Markdown は lint を通す**: `npx markdownlint-cli '**/*.md' --ignore node_modules`
