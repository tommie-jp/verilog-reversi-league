# live — 手元の対局の進み具合のページ

`scripts/battle.sh` で手元で打っている対局を、ブラウザで見るページ。
局ごとの盤・1 手の持ち時間の残り・優勢ゲージ・推定終了時刻が、手が進むたびに書き換わる。
ページから持ち時間を選んで打ち直せ、ゲーム開始・黒の手・白の手・終了で音が鳴る。
ゲーム開始の音と終了の音は、左上のメニュー (☰) の「声」で、それぞれチャイムか声 (VOICEVOX のキャラクターの「開始します」「終了しました」) を選べる。
見出しは「Verilog Reversi League（ローカル実行）」で (GitHub のこのリポジトリへのリンク)、その下に対局を動かしている PC の情報
(PC 名・CPU・BogoMIPS・メモリ・OS) を出す。順位表のサイト (公式の結果) と取り違えないように、ローカル実行であることを目立たせる。

ふだんは `scripts/battle.sh` が、ページを作ってサーバーを立てる。ここで直接さわるのは、ページを直すときだけ。

もう 1 つのページ `replay.html` は、Pages の盤のページ (ナビの「盤で見る」)。CI の順位表の局を、同じ盤・優勢ゲージ・持ち時間の棒・音で
再生するのと、CI が打っている最中の局をライブで映すのとを、1 つのページで受け持つ (入口は `src/boardMain.ts`)。
開いたときに、`?round=`・`?game=` があれば再生、`?live` があればライブ、どちらも無ければ、CI が打っていればライブ、
打っていなければ一番新しい回の再生にする。再生している間に CI が打ち始めても切り替えず、「ライブを見る」の知らせを出す。
`action.html` は、前のライブの URL (`live/action.html`) を `replay.html?live` へ移すだけのページ。
順位表のワークフロー (`league.yml`) が Vite で作り、Pages の `live/replay.html` に置く (サーバーは要らない)。
ページの作りを main に push すると、`pages.yml` が順位表を打たずにページだけを出し直す。
push する前に手元で試すときは、`scripts/pages-preview.sh` (Pages と同じページを作って `http://localhost:8800/` で配る。`-t` で実機向けのトンネル)。
同じ Pages の `history.json` を読み、棋譜と手ごとの考えた時間から進み具合の行を作り直して、打ったときの間合いで流す。
URL の `?round=<commit の頭 7 文字>` で回を、`&game=<番号>` で 1 局を選ぶ。回はページの中の選びでも選べる。
等速・4 倍・16 倍で流し、止められる (`src/replayMode.ts`)。成績のページの「▶ 全局を盤で再生する」と、対局の一覧の「▶」から開く。

ライブ (`src/liveMode.ts`) は、GitHub Actions で順位表の総当たりを打っている間、その様子を映す。
順位表のワークフローの対局のジョブが、ここのサーバーを立てて cloudflared のクイックトンネルで外に出し、
その場所を Pages の `live/current.json` に書く。ページは `current.json` を読み、トンネルへ WebSocket でつなぐ。
サーバーは、環境変数 `LIVE_ALLOWED_ORIGIN` に書いたオリジン (Pages) からの WebSocket だけを、手元のほかに受ける。
トンネルの先は参加者のコードを動かすジョブなので、届いた中身は形を確かめ (`shared/liveAction.ts`)、文字としてだけ描く。
目安の表示で、正式な結果は成績のページに出る。対局していなければ、そう知らせて再生へ案内する。
ライブでも再生でも、盤の上には、成績のページと同じ並びの対戦表を出す (`shared/liveMatrix.ts` が組み立て、`src/liveMatrix.ts` が描く)。
中身が変わったときだけ描き直し、横にスクロールした位置と、左に留めた行の番号は、描き直しても保つ。
打ち終わった組は「勝-敗-分」、打っている最中の局は黒と白の石の数を黄色の札で出し、手が進むたびに書き換える。
実行が始まってからトンネルにつながるまでの数分は、GitHub の REST API (ログインなし) で実行のジョブの様子を読んで出す
(`shared/actionsStatus.ts` と `src/actionsStatus.ts`)。

## 作り

| 置き場所 | 中身 |
| --- | --- |
| `index.html` | 手元の対局のライブのページ。Vite の入口 |
| `replay.html` | Pages の盤のページ (再生とライブ)。Vite のもう 1 つの入口。`src/boardMain.ts` がどちらで動くかを決め、`src/replayMode.ts` (時計は `src/replayClock.ts`) と `src/liveMode.ts` が動かす |
| `action.html` | 前のライブの URL を `replay.html?live` へ移すだけのページ。Vite の 3 つ目の入口 |
| `src/` | ブラウザの側 (TypeScript)。`main.ts` が WebSocket でつなぎ、`view.ts` が描き、`sound.ts` が鳴らし、`control.ts` が打ち直しを頼む。`soundPlan.ts` が鳴らす音を決め、`menu.ts` がメニューを閉じる |
| `src/links.ts` | CPU の名前を GitHub のページへのリンクにする (ID はプロフィール、CPU 名は `entries/` の置き場所、参考の相手はそのプログラム) |
| `src/assets/` | 声のファイル (`<start か end>-<声>.wav`)。`scripts/make-voice.sh` で作る |
| `src/style.css` | このページの見た目。順位表のサイトの見た目 (`../league/site.css`) に足す |
| `server/` | Node のサーバー (TypeScript のまま実行する)。`dist/` を配り、`/ws` (WebSocket) と `/api/restart` (打ち直し) を持つ。`host.ts` が PC の情報を集める |
| `shared/` | サーバーとブラウザの両方が使う型 (`progress.ts`)・版 (`appVersion.ts`)・進み具合の行から局ごとの様子を作る所 (`progressCore.ts`)・履歴の棋譜から進み具合の行を作り直す所 (`replayEvents.ts`)・ライブのページに届く中身を確かめる所 (`liveAction.ts`)・ライブのページの対戦表を組み立てる所 (`liveMatrix.ts`)・つながる前の Actions のジョブの様子を確かめる所 (`actionsStatus.ts`) |
| `scripts/version-up.ts` | 版の最後の数字を 1 つ上げる |
| `scripts/make-voice.sh` | 声のファイルを作り直す (VOICEVOX のエンジンを Docker で立てる) |
| `test/` | サーバーの試験と、鳴らす音を決める所・再生の決まりの試験 (`node --test`) |

盤の決まりは、順位表のサイトの棋譜の再生と同じ `../league/replay.js` を使う。

## 使い方

```bash
cd live
npm ci                  # 最初の 1 回。道具 (vite・typescript) を入れる
npm run dev             # ページだけを Vite で動かす (http://localhost:5173/)。直すとすぐ反映される
npm run build           # 版を 1 つ上げ、型を検査してから、dist/ にページを作る
npm run build:page      # 版を上げずに dist/ にページを作る (scripts/battle.sh が使う)
npm run typecheck       # 型の検査
npm test                # サーバーの試験
```

`npm run dev` のページは、`/ws` と `/api` を、別に立てたサーバー (既定 `http://127.0.0.1:8765`) へ中継する。
対局を `scripts/battle.sh` で動かしたまま `npm run dev` すると、本物の進み具合でページを直せる。
サーバーの場所を変えるときは `LIVE_SERVER=http://127.0.0.1:9000 npm run dev`。

サーバーだけを動かすとき (先に `npm run build:page` で `dist/` を作る):

```bash
node server/main.ts <進み具合のファイル> [ポート] [打ち直しの頼みのファイル]
```

## 版

版は `shared/appVersion.ts` (0.0.1 から)。ページの見出しの横に `ver0.0.1` のように出る。
ページを直して出すときは `npm run build` で作る。ビルドのたびに最後の数字が 1 つ上がる (`package.json` の `version` も)。

サーバーは、配るページ (`dist/index.html`) の中身から作った印をページに埋め、WebSocket でも送る。
サーバーが新しくなって印が変わると、開いたままのページが自分で読み直す。

## 声

ゲーム開始の音と終了の音は、左上のメニュー (☰) の「声」で、別々に選ぶ (開始は声で、終了はチャイム、のようにできる)。
選んだものはブラウザが覚える。黒の手・白の手の音は 1 秒ごとに鳴るので、声にはせず、短い音のまま。

メニューの「音量」のスライダー (0〜100%、最初は 100%) で、すべての音 (石の音・チャイム・声) の大きさをまとめて変えられる。
動かしている間に大きさが変わり、手を離すと試しに音を 1 つ鳴らす。決めた音量もブラウザが覚える。

| 選び方 | 開始の音 | 終了の音 |
| --- | --- | --- |
| チャイム (最初はこちら) | ド・ミ・ソ | ド・ミ・ソ・高いド |
| ずんだもん（あまあま） | 「開始します」の声 | 「終了しました」の声 |
| 四国めたん（ノーマル） | 同じ | 同じ |
| 四国めたん（あまあま） | 同じ | 同じ |
| 雨晴はう（ノーマル） | 同じ | 同じ |

- 音は「音を出す」を押してあるときだけ鳴る。メニューで選ぶと、選んだ音を試しに 1 度鳴らす
- いくつかの局が同時に始まっても・終わっても、開始の音・終了の音は 1 度だけ鳴らす。
  声が鳴っている間に次の声が来たら、鳴り終わってから続けて鳴らす (3 秒より先になる分は鳴らさない)
- 声のファイルを読み込めないときは、メニューに理由を出して、チャイムを鳴らす

声のファイル (`src/assets/`) は、[VOICEVOX](https://voicevox.hiroshiba.jp/) で作った。
クレジットは [VOICEVOX:ずんだもん](https://voicevox.hiroshiba.jp/product/zundamon/)、[VOICEVOX:四国めたん](https://voicevox.hiroshiba.jp/product/shikoku_metan/)、[VOICEVOX:雨晴はう](https://voicevox.hiroshiba.jp/product/amehare_hau/)。
ページのメニューにも、同じ公式ページへのリンクを張って出している。
この声のファイルを使うときは、VOICEVOX とキャラクターごとの利用規約に従い、同じクレジットを見える所に書くこと。

| 声 | 利用規約 |
| --- | --- |
| VOICEVOX (どの声にも当てはまる) | [VOICEVOX の利用規約](https://voicevox.hiroshiba.jp/term/) |
| ずんだもん・四国めたん | [音源の利用規約](https://zunko.jp/con_ongen_kiyaku.html) |
| 雨晴はう | [雨晴はうの利用規約](https://amehau.com/?page_id=225) |

声を足すときは、キャラクターの利用規約を先に読む。合成した音声の二次配布を禁じている声は、
このリポジトリ (公開) に声のファイルを置けないので、足さない。足せる声なら、`scripts/make-voice.sh` の `VOICES` と、
`src/soundPlan.ts` の `SOUND_CHOICES`・`SOUND_LABELS` に足し、メニューと README のクレジットにも、公式ページへのリンクを張って書く。

作り直すとき (言葉や声を変えるときは、スクリプトの頭の `VOICES` と `TEXTS` を変える):

```bash
live/scripts/make-voice.sh    # 最初の 1 回は、エンジンのイメージ (約 2 GB) を取ってくる
```

## 安全

- サーバーは手元 (127.0.0.1) だけに開く
- WebSocket と打ち直しは、このサーバーが出したページからだけ受け付ける (Origin を確かめる)
- 打ち直しの頼みは、決まった形 (`{"think": 60}` か `{"think": "ci"}`) だけを受け付け、頼みのファイルに 1 行書くだけ。
  対局を止めて打ち直すのは `scripts/battle.sh` がする
- `dist/` の外のファイルと、ドットで始まるファイルは返さない
