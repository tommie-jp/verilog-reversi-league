# ライブActionの仕組み

作成日: 2026-12-02

GitHub Actions で順位表の総当たりを打っている最中の様子を、Pages の盤のページのライブ
([live/replay.html?live](https://tommie-jp.github.io/verilog-reversi-league/live/replay.html?live)) で見られるようにした仕組みのメモ。
盤のページは、開いたときに CI が打っていればライブ、打っていなければ順位表の局の再生になる (前のライブのページ `live/action.html` は、ここへ移すだけ)。
図は Mermaid で書く (GitHub の画面でそのまま図になる)。

## やりたいこと

- 順位表の総当たりは、1 手 1 秒でも 10〜20 分かかる。その間、どの局がどこまで進んだかを、盤で見たい
- 手元の対局 (`scripts/battle.sh`) のライブのページと同じ見た目 (盤・優勢ゲージ・持ち時間の棒・音) で見たい
- 見るのに GitHub へのログインを要らなくしたい

## 結論

- 対局のジョブ (`play`) の中で、手元と同じライブのサーバーを立て、cloudflared のクイックトンネルで外に出す
- Pages のページは、トンネルの場所を `live/current.json` から読み、WebSocket でつなぐ。1 手ごとに、1 秒以内に届く
- Actions のログ (1 分ごとの表) とは別の道で届く。ページはログを読まない
- トンネルの先は参加者のコードを動かすジョブなので、ページに届く中身は偽られうる。
  ページは形を確かめて文字としてだけ描き、正式な結果は今までどおり、終わってから検証して成績のページに出す

## Actions のログを読む形にしなかった理由

はじめは「ページが Actions を見張り、ログから進み具合を読む」形を考えた。次の 2 つで、作れないと分かった。

- 走っている最中のジョブのログは、API で取れない (取れるのはジョブが終わってから)。試したところ、空が返った
- ログの取得には認証が要る。公開リポジトリでも、ブラウザから匿名では読めない。Pages のページにトークンは置けない

そこで、ランナーの中から進み具合を外へ押し出す道を作った。

## 全体の図

点線の枠は、参加者のコード (信用しないコード) が動く場所。Pages に書けるジョブ (`live`・`site`) では、参加者のコードを動かさない。

```mermaid
flowchart LR
    subgraph RUNNER["play のジョブ (ランナー)"]
        direction TB
        RUN["league.run<br>(審判。参加者の CPU を動かす)"]
        FILE[("progress.jsonl<br>1 手ごとに 1 行")]
        SRV["ライブのサーバー<br>live/server/main.ts<br>127.0.0.1:8765"]
        CF["cloudflared<br>(クイックトンネル)"]
        RUN -- "1 手ごとに書き足す" --> FILE
        FILE -- "0.3 秒ごとに見る" --> SRV
        SRV --- CF
    end

    CFNET["Cloudflare<br>https://&lt;名前&gt;.trycloudflare.com"]
    CF -- "外向きにつなぐ<br>(ランナーにポートは開けない)" --> CFNET

    subgraph JOBS["Pages に書けるジョブ"]
        LIVE["live のジョブ<br>トンネルの URL を確かめる"]
        SITE["site のジョブ<br>結果を検証して順位表を出す"]
    end

    subgraph PAGES["GitHub Pages"]
        CUR[("live/current.json<br>トンネルの場所")]
        ACT["live/replay.html<br>盤のページ (ライブ)"]
    end

    BROWSER["見る人のブラウザ"]

    CF -. "URL を成果物で渡す" .-> LIVE
    LIVE -- "書く (対局中)" --> CUR
    SITE -- "書く (対局していない)" --> CUR
    BROWSER -- "読む (20 秒ごと)" --> CUR
    BROWSER -- "開く" --> ACT
    BROWSER <-- "WebSocket<br>1 手ごとに押し出される" --> CFNET

    style RUNNER stroke-dasharray: 5 5
```

## 時間の流れ

1 回の順位表の実行で、各ジョブが何をするか。`page` が先に動き、`play` と `live` は並んで動く。

```mermaid
sequenceDiagram
    autonumber
    participant PG as page のジョブ
    participant PL as play のジョブ
    participant LV as live のジョブ
    participant ST as site のジョブ
    participant P as Pages
    actor V as 見る人

    PG->>PG: Vite でページを作る (action.html・replay.html)
    par
        PL->>PL: 道具を入れ、参加者の CPU をプログラムにする
        PL->>PL: ライブのサーバーとトンネルを立てる
        PL->>PL: トンネルごしに返事が届くまで待つ
        PL-->>LV: トンネルの URL (成果物 live-url)
    and
        LV->>LV: 成果物が届くまで 10 秒ごとに待つ (最大 10 分)
    end
    LV->>LV: URL の形を確かめる (*.trycloudflare.com だけ)
    LV->>P: 履歴はそのままで出し直す (current.json に URL)
    V->>P: ライブのページを開き、current.json を読む
    V->>PL: トンネルへ WebSocket でつなぐ
    loop 総当たりが終わるまで
        PL-->>V: 1 手ごとに、全局の様子を押し出す
    end
    PL-->>ST: 結果 (成果物 league-results)
    ST->>ST: 結果を検証し、履歴に 1 回分を足す
    ST->>P: 新しい順位表を出す (current.json は「対局していない」)
    V->>P: 20 秒ごとに current.json を読む
    Note over V: 「対局していない」に変わったら、再生のページへ案内する
```

## 1 手が画面に届くまで

Actions のログとライブのページは、同じ進み具合を別の道で届ける。

| 見る所 | 届く道 | 更新の間隔 |
| --- | --- | --- |
| Actions のログ | `league.run --report-seconds 60` が表を標準エラーに出す | 1 分ごと |
| ライブのページ | 進み具合のファイル → ライブのサーバー → トンネル → ブラウザ | 1 手ごと (遅れは 1 秒以内) |

ログを 1 分ごとにしたのは、ログを読む人のため。1 手ごとに表を出すと、ログが何千行にもなる。

```mermaid
sequenceDiagram
    participant R as league.run (審判)
    participant F as progress.jsonl
    participant S as ライブのサーバー
    participant T as トンネル (Cloudflare)
    participant B as ブラウザ

    R->>F: 1 手打つたびに 1 行足す
    loop 0.3 秒ごと
        S->>F: 大きさが増えたかを見る
    end
    S->>S: 増えた行を読み、全局の様子を作る
    S->>T: WebSocket の 1 フレーム (全局の様子の JSON)
    T->>B: そのまま届く
    B->>B: 形を確かめてから描く (対戦表・盤・ゲージ・持ち時間の棒・音)
```

ライブのサーバーと、届いた行から局ごとの様子を作る所は、手元の `scripts/battle.sh` のページと同じもの。
違いは、サーバーがランナーの中にあることと、間にトンネルが入ることと、盤の上に対戦表を出すこと。

対戦表は成績のページと同じ並び (前回の順位の順、参考の相手は欄の後ろだけ) で、届いた全局の様子から組み立てる。
打ち終わった組は行の CPU から見た「勝-敗-分」、打っている最中の局は黒と白の石の数 (●黒-○白) を黄色の札で出す。

## つながるまでの数分

実行が始まってから、`play` がトンネルを張り、`live` がその場所を Pages に書くまで、数分かかる
(CPU をプログラムにするのに 1 分ほど、Pages へ出すのに 1 分ほど)。その間 `current.json` は「対局していない」のままなので、
ページは GitHub の REST API で、実行が始まったかとジョブの様子を読んで出す。

| 場面 | 読むもの | 間隔 |
| --- | --- | --- |
| `current.json` に場所が無い | 順位表のワークフローの最新の実行 (`actions/workflows/league.yml/runs?per_page=1`) | 2 分ごと |
| 実行が始まったが、まだつながっていない | その実行のジョブの一覧 (`actions/runs/<番号>/jobs`)。ジョブごとに、済み・動いている段と経った時間・待ちを出す | 30 秒ごと |
| WebSocket がつながっている | 読まない (盤と対戦表が手ごとに届く) | — |

公開リポジトリなので、ログインなしで読める (ブラウザからも読める)。ただし、1 つの IP で 1 時間に 60 回まで。
残りが 10 回を切るか上限に当たったら、10 分ごとに空ける。読めなくても、ライブの表示は続く。

## live/current.json の移り変わり

ライブのページは、20 秒ごとに `live/current.json` を読み、トンネルの場所が変わればつなぎ直す。

```mermaid
stateDiagram-v2
    state "対局していない" as IDLE
    state "対局中" as LIVE
    state "止まったまま" as STALE

    [*] --> IDLE
    IDLE --> LIVE: live のジョブが URL を書く
    LIVE --> IDLE: site のジョブが順位表を出す
    LIVE --> STALE: play が途中で失敗・取り消し
    STALE --> LIVE: 次の順位表で live が URL を書く
    STALE --> IDLE: 次の順位表で site が出す

    IDLE: url と run が null
    IDLE: ページは再生のページへ案内する
    LIVE: url はトンネルの場所、run は実行の番号
    LIVE: ページはトンネルへつなぐ
    STALE: url は残るが、トンネルは閉じている
    STALE: ページは 1 分ごとにつなぎ直す
```

`play` が途中で失敗すると `site` が動かないので、閉じたトンネルの場所が残る。
ページは、続けて 12 回 (1 分ほど) つながらなければ、つなぎ直す間隔を 1 分に空ける。

## 信用しないコードとの境界

`play` のジョブは、参加者が書いた Verilog から作ったプログラムを動かす。そのジョブの中のものは、すべて参加者のコードに書き換えられうるとみなす。

| 参加者のコードにできること | 起きること | 守り |
| --- | --- | --- |
| ライブのサーバーを止めて、偽の進み具合を流す | ライブのページに偽の盤が映る | 表示だけの目安と割り切る。ページは届いた中身の形を確かめ (`live/shared/liveAction.ts`)、知らない項目は捨て、文字としてだけ描く (`innerHTML` を使わない)。正式な結果は `site` が検証して出す |
| 自分で張ったトンネルの URL を成果物にする | ライブのページが、そのトンネルにつなぐ | 上と同じ。`*.trycloudflare.com` のほかの URL は、`live` のジョブとページの両方で断る |
| 細工した zip を `live-url` の名前で上げる | `live` のジョブがそれを読む | 展開しない。リポジトリの外で `url.txt` だけを読み、1 行・200 字に切り、形を確かめる |
| 再生のページの部品を差し替える | Pages に偽の JavaScript が載る | `play` は `page` の後に動く。成果物の名前は 1 回の実行で 1 つなので、後から同じ名前では上げられない |
| 書き込み権限や secret を使う | — | `play` には `contents: read` だけを渡し、secret は渡さない。トンネルも secret なしで張れる |

ライブのサーバーは、手元 (`localhost`) のページのほかに、環境変数 `LIVE_ALLOWED_ORIGIN` のオリジン (Pages) からの WebSocket だけを受ける。
受けるのは読むだけの WebSocket で、打ち直し (`/api/restart`) は受けない (CI では打ち直しのファイルを渡さないので、そもそも無い)。

## うまくいかないとき

- **トンネルが張れない**: Cloudflare のクイックトンネルは無料で、動く保証がない。張れなければ `play` は警告を出して対局を続け、
  `live` は何も出さない。ライブが見えないだけで、順位表は今までどおり出る
- **張った直後につながらない**: トンネルの名前が DNS に広まるまで、少しかかる (「無い」という答えは最大 60 秒覚えられる)。
  `play` は、トンネルごしにサーバーの返事が届くのを確かめてから URL を渡す
- **原因を調べる**: `play` の「ライブのサーバーとトンネルを立てる」と「ライブのサーバーとトンネルの終わりの様子」のステップに、
  cloudflared とサーバーのログが出る

## 関係するファイル

| ファイル | 役目 |
| --- | --- |
| [.github/workflows/league.yml](../.github/workflows/league.yml) | `play` (サーバーとトンネル)・`live` (場所を Pages に知らせる)・`site` (順位表と「対局していない」) |
| [league/run.py](../league/run.py) | `--progress` で 1 手ごとに進み具合を書き、`--report-seconds` でログに表を出す |
| [league/site.py](../league/site.py) | `rebuild` (履歴を足さずに作り直す) と `live/current.json` の書き出し |
| [live/server/main.ts](../live/server/main.ts) | ライブのサーバー。`LIVE_ALLOWED_ORIGIN` のオリジンからの WebSocket も受ける |
| [live/replay.html](../live/replay.html)・[live/src/boardMain.ts](../live/src/boardMain.ts)・[live/src/liveMode.ts](../live/src/liveMode.ts) | 盤のページと、そのライブ |
| [live/shared/liveAction.ts](../live/shared/liveAction.ts) | `current.json` とトンネルから届く中身の形を確かめる |
| [live/shared/progressCore.ts](../live/shared/progressCore.ts) | 進み具合の行から局ごとの様子を作る (サーバー・再生のページと共有) |

## 参考リンク

- [Cloudflare: Quick Tunnels (TryCloudflare)](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)
- [cloudflared のリリース](https://github.com/cloudflare/cloudflared/releases)
- [GitHub Docs: ワークフローの実行ログを使う](https://docs.github.com/ja/actions/monitoring-and-troubleshooting-workflows/monitoring-workflows/using-workflow-run-logs)
- [02-全体の構成.md](02-全体の構成.md) — ワークフロー全体と、信用しないコードの扱い
