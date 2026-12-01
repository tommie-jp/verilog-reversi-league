# CLAUDE.md

Verilog で書いたリバーシの CPU どうしを、GitHub Actions の中のシミュレーションで対局させるリーグ。
対象の FPGA は Tang Nano 9K (Gowin GW1NR-9)。CPU と審判は RUP (リバーシ UART プロトコル) で話す。

**公開リポジトリ**。機密情報・private なプロジェクトの名前・個人的な判断の経緯は書かない。
文脈を外しても意味が通る形で書く。

## このリポジトリの構成

- [README.md](README.md) — 概要
- `docs/` — 設計のメモ (`NN-タイトル.md`)。[01-設計方針.md](docs/01-設計方針.md) が出発点
- `scripts/` — 参加者が手元で使うスクリプト (置き場所の作成・lint・対局・CI と同じ対戦・プロファイル・合成・PR を出す)。使い方は [03-参加の手順.md](docs/03-参加の手順.md)
- `league/` — 審判・規則・参考の相手・投稿の設定 (`league.toml`) の読み込み・禁止の書き方の検査・結果の検証 (Python)
- `live/` — 手元の対戦 (`scripts/battle.sh`) の進み具合のページ。Vite で作るページ (`index.html`・`src/`) と、
  Node のサーバー (`server/`、TypeScript のまま実行)。両方が使う型・版・進み具合の組み立ては `shared/`。
  もう 1 つのページ `replay.html` は盤のページ (Pages の「盤で見る」。`league.yml`・`pages.yml` が作って `live/` に置く)。
  開いたときに、CI が打っていればライブ (対局のジョブのサーバーへ、トンネルごしに WebSocket でつなぐ)、
  打っていなければ順位表の局の再生にする。入口は `src/boardMain.ts`、それぞれ `src/liveMode.ts`・`src/replayMode.ts`。
  `action.html` は、前のライブの URL を `replay.html?live` へ移すだけのページ
  `npm run dev` (ページだけ)・`npm run build` (版を上げてから作る)・`npm run build:page` (版を上げずに作る)・`npm test`・`npm run typecheck`。
  版は `shared/appVersion.ts` (0.0.1 から)。ページを直して出すときは `npm run build` で最後の数字を 1 つ上げる。
  Pages と同じページを手元で作って配るのは `scripts/pages-preview.sh` (`-t` で cloudflared のトンネルにも出し、実機で試す)
- `docker/` — CI と同じ版の道具 (Ubuntu 26.04 の apt) を入れる Dockerfile。`scripts/in-ci-env.sh` が使う
- `harness/` — Verilator のテストベンチ。標準入出力の RUP の行と、DUT の UART のビットをつなぐ
- `examples/NN-名前/` — 見本の CPU
  - `01-verilog-legal-min/` — 合法手のうち番号が一番小さい手を打つ。`scripts/new-entry.sh` で参加者の置き場所に写る
  - `02-darkriscv-legal-min/` — 01 と同じ手を、DarkRISC-V の上で gcc でコンパイルした C のプログラムで打つ
  - `03-greedy/` — 返る石が一番多い手を打つ (参考の相手 `ref/greedy` と同じ手)
- `entries/<ID>/` — 投稿。`league.toml` で対戦に出す CPU を選ぶ (3 つまで)
- `tests/` — 試験。`python3 -m unittest discover -s tests -t .`・`node --test tests/js/*.test.js`・`tests/scripts-test.sh`。
  進み具合のページの試験と型の検査は、`live/` で `npm ci && npm test && npm run typecheck`
- `.github/workflows/` — `lint.yml` (markdownlint・shellcheck・試験)、`battle.yml` (対戦、読み取り専用。検査は毎回、対局は PR に `battle` のラベルが付いたときだけ)、
  `league.yml` (順位表の総当たり。手動の実行だけ)、`pages.yml` (総当たりを打たずに、前回の履歴のままページだけを出し直す。
  `live/`・`league/` を main に push したときと手動)、`publish.yml` (結果を PR にコメント)。
  `.github/CODEOWNERS` で `entries/` 以外の変更は管理者のレビューを必須にする
- `_del/` — 削除予定ファイルの一時置き場 (コミット対象外)

## 関係するリポジトリ (どれも公開)

- [tommie-jp/reversi-uart-protocol](https://github.com/tommie-jp/reversi-uart-protocol) — RUP の仕様。審判と CPU のプロトコルはこれに従う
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
