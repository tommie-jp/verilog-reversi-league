"""Pages に出す成績と履歴のページを作る。

履歴 (league.history) から、次のファイルを出力先に書く。
    index.html     最新の総当たりの順位表・対戦表・対局の一覧と、過去の回の一覧
    round-<日時>-<commit>.html  過去の回ごとの順位表・対戦表・対局の一覧
    history.html   成績のページの「過去の回」へ移す (前は全回の一覧だった。共有されたリンクのために残す)
    history.json   次の回で取ってきて使う履歴
    style.css      見た目
    replay.js      棋譜を 1 手ずつ再生する盤
    .nojekyll      Pages に Jekyll を通させない

結果の中の名前や detail は信用しない入力から来るので、HTML に出すときは必ず escape する。
build では、各回と各局に、盤で再生するページ (live/replay.html。live/ の Vite で作り、league.yml が置く) へのリンクを付ける。
build では、結果が main の entries/ どおりの総当たりかを league.audit で確かめてから履歴に足す。
--summary を付けると、同じ順位表を Markdown にしてそのファイルに足す (Actions の Job summary 用)。

使い方:
    python3 -m league.site build --results <結果の JSON> --previous <前回の history.json> \\
        --commit <SHA> --date <YYYY-MM-DDTHH:MM:SSZ> --repo <owner/name> --out <出力先> [--summary <ファイル>]
    python3 -m league.site preview --results <結果の JSON> --out <出力先> \\
        [--commit <SHA>] [--date <YYYY-MM-DDTHH:MM:SSZ>] [--repo <owner/name>]
--previous のファイルが無ければ、履歴は今回の 1 回分から始める。
rebuild は、前回の履歴のまま (回を足さずに) ページを作り直す。順位表を打ち始めるときに、盤のページのライブ
(live/replay.html) へ、ライブのサーバーの場所を知らせるのに使う (pages.yml は、ページだけを出し直すのに使う):
    python3 -m league.site rebuild --previous <前回の history.json> --repo <owner/name> --out <出力先> \\
        --live-url <https://….trycloudflare.com> --live-run <Actions の実行の番号>
build と rebuild は live/current.json も書く。--live-url を付けなければ「いまは対局していない」になる。
preview は、手元で打たせた結果 (scripts/battle.sh) を、Pages と同じ形のページにする。
総当たりかどうかは確かめず、履歴も足さない。打っている最中の、途中までの結果でも作れる。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from html import escape
from pathlib import Path
from typing import Any

from league.audit import AuditError, audit_round_robin
from league.entries import all_active_cpus
from league.history import HistoryError, add_round, empty_history, load_history, make_round
from league.opponents import REFERENCE_OPPONENTS
from league.ranking import player_rows, ranking
from league.results import REASON_TEXT, ResultsError, load, standings
from league.results import _escape as escape_markdown
from league.run import REFERENCE_PREFIX

SITE_TITLE = "Verilog Reversi League"
JST = timezone(timedelta(hours=9), "JST")
STYLE_PATH = Path(__file__).with_name("site.css")
REPLAY_PATH = Path(__file__).with_name("replay.js")
REPO_PATTERN = re.compile(r"[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}", re.ASCII)
SHORT_SHA = 7
# 対局を盤で再生するページ (live/replay.html)。league.yml が、Vite で作って Pages の live/ に置く
REPLAY_PAGE = "live/replay.html"
# 盤のページ (再生とライブ) のナビでの名前
BOARD_LABEL = "盤で見る"
# 成績のページの「過去の回」の節の id
PAST_ID = "past"
# ヘッダーの「QR」を動かす部品 (live/src/siteHeader.ts を Vite で作ったもの)。league.yml が live/ に置く
SITE_HEADER_SCRIPT = "live/assets/site-header.js"
# ヘッダーのナビの、リポジトリの外のページ
RUP_URL = "https://github.com/tommie-jp/reversi-uart-protocol"
GUIDE_PATH = "blob/main/docs/03-%E5%8F%82%E5%8A%A0%E3%81%AE%E6%89%8B%E9%A0%86.md"  # docs/03-参加の手順.md
EXTERNAL = 'target="_blank" rel="noopener noreferrer"'
LIVE_CURRENT = "live/current.json"
# ライブのサーバーは cloudflared のクイックトンネルで出す。その URL だけを受け付ける
# (live/shared/liveAction.ts の TUNNEL_PATTERN と同じ)
LIVE_URL_PATTERN = re.compile(r"https://[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com", re.ASCII)

Results = dict[str, Any]
Record = dict[str, int]


# ---- 集計 ----


def head_to_head(results: Results) -> dict[tuple[str, str], Record]:
    """(自分, 相手) ごとの勝ち・負け・引き分け。自分の側から見た数。"""
    table: dict[tuple[str, str], Record] = {}
    for game in results["games"]:
        for me, color, them in ((game["black"], "black", game["white"]), (game["white"], "white", game["black"])):
            current = table.get((me, them), {"wins": 0, "losses": 0, "draws": 0})
            key = "draws" if game["winner"] == "draw" else "wins" if game["winner"] == color else "losses"
            table[(me, them)] = {**current, key: current[key] + 1}
    return table


# ---- 表示の部品 ----


def format_date(date: str) -> str:
    moment = datetime.strptime(date, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    return moment.astimezone(JST).strftime("%Y-%m-%d %H:%M (JST)")


def player_link(name: str, kind: str, repo: str) -> str:
    if kind == "reference":
        return f'{escape(name)} <span class="tag">参考</span>'
    url = f"https://github.com/{repo}/tree/main/entries/{name}"
    return f'<a href="{escape(url)}">{escape(name)}</a>'


def commit_link(commit: str, repo: str) -> str:
    url = f"https://github.com/{repo}/commit/{commit}"
    return f'<a href="{escape(url)}"><code>{escape(commit[:SHORT_SHA])}</code></a>'


def rate(row: dict[str, Any]) -> str:
    return f"{row['points'] / row['games'] * 100:.1f}%" if row["games"] else "—"


def table(
    headers: list[str],
    rows: list[list[str]],
    numeric_from: int = 99,
    extras: list[str] | None = None,
    class_name: str = "",
) -> str:
    """セルの中身は呼ぶ側で escape 済みの HTML。numeric_from 列目からは右寄せ。

    extras を渡すと、各行の下に表の幅いっぱいの行を足して、その HTML を置く (空文字なら足さない)。
    class_name を渡すと、<table> にその class を付ける。
    """
    head = "".join(f'<th{" class=num" if i >= numeric_from else ""}>{h}</th>' for i, h in enumerate(headers))
    body = []
    for row, extra in zip(rows, extras or [""] * len(rows)):
        cells = "".join(f'<td{" class=num" if i >= numeric_from else ""}>{c}</td>' for i, c in enumerate(row))
        body.append(f'<tr class="has-extra">{cells}</tr>' if extra else f"<tr>{cells}</tr>")
        if extra:
            body.append(f'<tr class="extra"><td colspan="{len(headers)}">{extra}</td></tr>')
    table_class = f' class="{class_name}"' if class_name else ""
    return (
        f'<div class="scroll"><table{table_class}><thead><tr>{head}</tr></thead>'
        f'<tbody>{"".join(body)}</tbody></table></div>'
    )


# ---- 各節 ----


def standings_section(results: Results, repo: str) -> str:
    kinds = results["players"]
    ranked = [
        [
            f'<span class="rank rank-{row["rank"]}">{row["rank"]}</span>',
            player_link(row["name"], "hdl", repo),
            str(row["games"]),
            str(row["wins"]),
            str(row["losses"]),
            str(row["draws"]),
            f'<strong>{row["points"]:g}</strong>',
            rate(row),
            f'{row["disc_diff"]:+d}',
        ]
        for row in ranking(results)
    ]
    references = [
        [
            player_link(row["name"], kinds[row["name"]], repo),
            str(row["games"]),
            str(row["wins"]),
            str(row["losses"]),
            str(row["draws"]),
            f'{row["disc_diff"]:+d}',
        ]
        for row in sorted(player_rows(results, "reference"), key=lambda r: r["name"])
    ]
    parts = [
        "<h2>順位表</h2>",
        '<p class="note">勝ちは 1 点、引き分けは 0.5 点。勝ち点が同じなら、石の差の合計で並べる。</p>',
        table(["順位", "CPU", "局", "勝", "敗", "分", "勝ち点", "勝率", "石の差"], ranked, numeric_from=2),
    ]
    if references:
        parts += [
            "<h3>参考の相手</h3>",
            '<p class="note">強さの目安として並べる。順位は付けない。</p>',
            table(["相手", "局", "勝", "敗", "分", "石の差"], references, numeric_from=1),
        ]
    return "\n".join(parts)


def matrix_cell(record: Record | None, same: bool, kifu: int | None = None) -> str:
    """kifu (その組の最初の局の番号) を渡すと、「勝-敗-分」をその組の棋譜へのリンクにする。"""
    if same:
        return '<span class="muted">—</span>'
    if record is None:
        return ""
    wins, losses, draws = record["wins"], record["losses"], record["draws"]
    mood = "win" if wins > losses else "loss" if wins < losses else "even"
    text = f"{wins}-{losses}-{draws}"
    if kifu is None:
        return f'<span class="{mood}">{text}</span>'
    return f'<a class="{mood}" href="#{kifu_id(kifu)}" title="この組の棋譜を開く">{text}</a>'


def kifu_id(number: int) -> str:
    """成績のページの、局 (1 から数える番号) の棋譜の id。"""
    return f"kifu-{number}"


def pair_starts(results: Results) -> dict[tuple[str, str], int]:
    """(自分, 相手) ごとの、その組の最初の局の番号 (1 から数える)。両方の向きで引ける。"""
    first: dict[frozenset[str], int] = {}
    for number, game in enumerate(results["games"], start=1):
        first.setdefault(frozenset((game["black"], game["white"])), number)
    return {
        (game[side], game[other_side]): first[frozenset((game["black"], game["white"]))]
        for game in results["games"]
        for side, other_side in (("black", "white"), ("white", "black"))
    }


def matrix_label(number: int, name: str) -> str:
    """対戦表の行と欄の見出し。番号 (#1, #2, …) だけを出し、名前はマウスを載せたときに出す。"""
    return f'<span title="{escape(name)}">#{number}</span>'


def matrix_legend(columns: list[str], kinds: dict[str, str], repo: str) -> str:
    """対戦表の番号と CPU の名前の凡例。"""
    items = "".join(
        f'<li><span class="legend-number">#{number}</span> {player_link(name, kinds[name], repo)}</li>'
        for number, name in enumerate(columns, start=1)
    )
    return f'<ul class="matrix-legend">{items}</ul>'


def matrix_section(results: Results, repo: str) -> str:
    """対戦表。CPU の名前は凡例にまとめて番号を振り (順位の順、参考の相手は後)、行と欄には番号だけを書く。"""
    kinds = results["players"]
    rows_names = [row["name"] for row in ranking(results)]
    columns = rows_names + sorted(n for n, k in kinds.items() if k == "reference")
    numbers = {name: number for number, name in enumerate(columns, start=1)}
    pairs = head_to_head(results)
    # 棋譜のある回 (version 2 から) は、「勝-敗-分」を押すとその組の棋譜へ飛ぶ
    starts = pair_starts(results) if results["version"] >= 2 else {}
    headers = ["", *(matrix_label(numbers[n], n) for n in columns)]
    rows = [
        [
            matrix_label(numbers[me], me),
            *(matrix_cell(pairs.get((me, them)), me == them, starts.get((me, them))) for them in columns),
        ]
        for me in rows_names
    ]
    jump = "押すと、その組の 2 局の棋譜を開く。" if starts else ""
    return "\n".join(
        [
            "<h2>対戦表</h2>",
            '<p class="note">行の CPU から見た「勝-敗-分」。1 組につき先手と後手を入れ替えて 2 局打つ。'
            f"同じ参加者の CPU どうしも打つ。{jump}</p>",
            matrix_legend(columns, kinds, repo),
            table(headers, rows, class_name="matrix"),
        ]
    )


def winner_text(game: dict[str, Any], kinds: dict[str, str], repo: str) -> str:
    if game["winner"] == "draw":
        return "引き分け"
    return player_link(game[game["winner"]], kinds[game[game["winner"]]], repo)


US_PER_MS = 1_000
US_PER_S = 1_000_000
NO_TIME = "—"


def _three_digits(value: float) -> str:
    """有効数字 3 桁ほどで表す (1.08・12.3・123)。"""
    for limit, digits in ((10, 2), (100, 1)):
        if round(value, digits) < limit:
            return f"{value:.{digits}f}"
    return f"{value:.0f}"


def format_time(time_us: int | None) -> str:
    """1 手の時間を、桁に合う単位で表す (516 µs・1.08 ms・12.3 s)。測っていない手は NO_TIME。"""
    if time_us is None:
        return NO_TIME
    if time_us < US_PER_MS:
        return f"{time_us} µs"
    if round(time_us / US_PER_MS) < US_PER_MS:
        return f"{_three_digits(time_us / US_PER_MS)} ms"
    return f"{_three_digits(time_us / US_PER_S)} s"


def side_times(times: list[int | None]) -> str:
    """片方の手番の時間のまとめ。測った手が無ければ NO_TIME。"""
    measured = [time for time in times if time is not None]
    if not measured:
        return NO_TIME
    return f"合計 {format_time(sum(measured))}・最長 {format_time(max(measured))}"


def side_depths(depths: list[int | None]) -> str:
    """片方の手番の読みの深さのまとめ。知らせた手が無ければ NO_TIME。"""
    known = [depth for depth in depths if depth is not None]
    if not known:
        return NO_TIME
    return f"最深 {max(known)} 手・最浅 {min(known)} 手"


def depth_span(depths: list[int | None] | None, ply: int) -> str:
    if depths is None or depths[ply] is None:
        return ""
    return f'<span class="d">{depths[ply]} 手</span>'


def kifu_attributes(number: int | None, pair: int | None) -> str:
    """棋譜の <details> の id と組の印。番号は数なので escape は要らない。"""
    if number is None:
        return ""
    return f' id="{kifu_id(number)}" data-pair="{pair if pair is not None else number}"'


def kifu_cell(game: dict[str, Any], number: int | None = None, pair: int | None = None) -> str:
    """棋譜を開いて見る欄。

    再生の盤 (replay.js が data-moves から作る)、1 手ずつの並び (黒・白の印つき。押すとその局面に飛ぶ)、
    パスを除いた続け書きの文字列。時間のある回 (version 3) は、手ごとの時間と、黒・白の合計と最長も出す。
    読みの深さのある回 (version 4) は、CPU が知らせた深さ (何手先まで読んだか) と、黒・白の最深と最浅も出す。
    再生は手だけを使い、時間と深さは使わない。
    """
    times: list[int | None] | None = game.get("times_us")
    depths: list[int | None] | None = game.get("depths")
    has_depths = depths is not None and any(depth is not None for depth in depths)
    items = "".join(
        f'<li class="{"b" if i % 2 == 0 else "w"}" data-ply="{i + 1}"><i></i>{escape("パス" if move == "pass" else move)}'
        + (depth_span(depths, i) if has_depths else "")
        + (f'<span class="t">{escape(format_time(times[i]))}</span>' if times is not None else "")
        + "</li>"
        for i, move in enumerate(game["moves"])
    )
    text = "".join(move for move in game["moves"] if move != "pass")
    summary = (
        f'<p class="kifu-times">時間: <span>黒 {escape(side_times(times[0::2]))}</span> / '
        f'<span>白 {escape(side_times(times[1::2]))}</span></p>'
        if times is not None
        else ""
    )
    if has_depths:
        assert depths is not None
        summary += (
            f'<p class="kifu-times">読み: <span>黒 {escape(side_depths(depths[0::2]))}</span> / '
            f'<span>白 {escape(side_depths(depths[1::2]))}</span></p>'
        )
    list_class = ' class="has-times has-depths"' if has_depths else ' class="has-times"' if times is not None else ""
    return (
        f'<details class="kifu"{kifu_attributes(number, pair)}><summary>棋譜 ({len(game["moves"])} 手)</summary>'
        '<div class="kifu-body">'
        f'<div class="replay" data-moves="{escape(" ".join(game["moves"]))}"></div>'
        f'<div class="kifu-list">{summary}<ol{list_class}>{items}</ol>'
        f'<p class="kifu-text"><code>{escape(text)}</code></p></div>'
        "</div></details>"
    )


def can_replay(results: Results) -> bool:
    """盤で再生できる回か。再生には棋譜 (moves、version 2 から) が要る。"""
    return results["version"] >= 2


def replay_href(commit: str, number: int | None = None) -> str:
    """回 (と局) を盤で再生するページへのリンク先。escape 済み。"""
    game = "" if number is None else f"&game={number}"
    return escape(f"{REPLAY_PAGE}?round={commit[:SHORT_SHA]}{game}")


def games_section(
    results: Results, repo: str, title: str = "対局の一覧", replay_commit: str | None = None, anchors: bool = False
) -> str:
    """replay_commit を渡すと、各局に、その局を盤で再生するページへのリンク (▶) を付ける。
    anchors なら、各局の棋譜に id (対戦表から飛ぶ先) と、同じ組の 2 局で同じ印 (data-pair) を付ける。
    id はページの中で 1 つにするため、1 つの回しか出さない成績のページだけで付ける。

    棋譜を記録していない回 (version 1) は再生できないので、渡されてもリンクを付けない。
    """
    kinds = results["players"]
    if not can_replay(results):
        replay_commit = None
    rows = []
    for number, game in enumerate(results["games"], start=1):
        reason = escape(REASON_TEXT[game["reason"]])
        if game["detail"]:
            reason += f' <span class="muted">({escape(game["detail"])})</span>'
        rows.append(
            [
                str(number),
                player_link(game["black"], kinds[game["black"]], repo),
                player_link(game["white"], kinds[game["white"]], repo),
                f'{game["black_discs"]}-{game["white_discs"]}',
                winner_text(game, kinds, repo),
                reason,
                str(game["plies"]),
                *(
                    [f'<a href="{replay_href(replay_commit, number)}" title="この局を盤で再生する">▶</a>']
                    if replay_commit is not None
                    else []
                ),
            ]
        )
    has_moves = results["version"] >= 2
    if has_moves and anchors:
        starts = pair_starts(results)
        extras = [
            kifu_cell(game, number, starts[(game["black"], game["white"])])
            for number, game in enumerate(results["games"], start=1)
        ]
    elif has_moves:
        extras = [kifu_cell(game) for game in results["games"]]
    else:
        extras = None
    note = "棋譜は各局の下の「棋譜」を開くと見られる。手数にはパスを含み、続け書きの棋譜はパスを除いたもの。"
    if results["version"] >= 3:
        note += "手の横の数字は、考える時間 (Tang Nano 9K の 27 MHz のクロックで数えたもの。返事を UART で送る時間は入らない)。参考の相手は測らない (—)。"
    if results["version"] >= 4:
        note += "「N 手」は、CPU が知らせた読みの深さ (何手先まで読んだか。RUP の ST d=N の行)。知らせない CPU の手には出ない。"
    headers = ["#", "黒 (先手)", "白 (後手)", "石", "勝ち", "終わり方", "手数"]
    if replay_commit is not None:
        headers.append("再生")
        note += "「▶」を押すと、その局を盤で再生する (CI で打ったときの間合いのまま)。"
    return "\n".join(
        [
            f"<h2>{escape(title)}</h2>",
            f'<p class="note">石は「黒-白」。{note if has_moves else "この回は棋譜を記録していない。"}</p>',
            table(headers, rows, extras=extras),
        ]
    )


def round_meta(item: dict[str, Any], repo: str, replay: bool = False) -> str:
    """回の日時・commit・局の数。replay なら、全局を盤で再生するページへのリンクも付ける。"""
    text = f'{escape(format_date(item["date"]))} · commit {commit_link(item["commit"], repo)} · {len(item["results"]["games"])} 局'
    if replay and can_replay(item["results"]):
        text += f' · <a href="{replay_href(item["commit"])}">▶ 全局を盤で再生する</a>'
    return text


# ---- ページ ----


def header_nav(current: str, repo: str, live: bool) -> str:
    """ヘッダーのナビ。盤のページ (live/replay.html) と同じ並び。live なら、盤のページへのリンクも出す。"""
    inside = [("index.html", "成績")]
    if live:
        inside += [(REPLAY_PAGE, BOARD_LABEL)]
    repo_url = f"https://github.com/{repo}"
    outside = [(f"{repo_url}/{GUIDE_PATH}", "参加の手順"), (RUP_URL, "RUP (プロトコル)"), (repo_url, "GitHub")]
    links = [
        f'<a href="{escape(href)}"{" aria-current=page" if href == current else ""}>{label}</a>' for href, label in inside
    ] + [f'<a href="{escape(href)}" {EXTERNAL}>{escape(label)}</a>' for href, label in outside]
    return f'<nav aria-label="ページの一覧">{"".join(links)}</nav>'


QR_DIALOG = """<dialog class="qr-dialog" id="qr-dialog" aria-labelledby="qr-title">
<form method="dialog">
<h3 id="qr-title">このページの QR コード</h3>
<img id="qr-image" alt="このページの URL の QR コード" width="240" height="240">
<p class="note qr-url" id="qr-url"></p>
<div class="qr-dialog-buttons"><button value="close" autofocus>閉じる</button></div>
</form>
</dialog>
"""


def page(title: str, current: str, body: str, repo: str, live: bool = False) -> str:
    """live なら、再生とライブのページへのリンクと、ヘッダーの右端の「QR」を出す (Pages に live/ を置くとき)。"""
    nav = header_nav(current, repo, live)
    qr_button = (
        '<button type="button" class="qr-button" id="qr-open" aria-haspopup="dialog" '
        'title="このページの QR コードを出す">QR</button>'
        if live
        else ""
    )
    qr_script = f'<script type="module" src="{SITE_HEADER_SCRIPT}"></script>\n' if live else ""
    return f"""<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)} | {SITE_TITLE}</title>
<link rel="stylesheet" href="style.css">
<script src="replay.js" defer></script>
{qr_script}</head>
<body>
<header>
<div class="wrap">
<p class="eyebrow">Verilog で書いたリバーシの CPU のリーグ</p>
<div class="head-row">
<h1><a href="index.html">{SITE_TITLE}</a></h1>
{qr_button}
</div>
{nav}
</div>
</header>
<main class="wrap">
{body}
</main>
<footer class="wrap">
<p>合法手と勝敗は審判が判定する。考える時間はクロック数で数えるので、同じ投稿なら結果は毎回同じになる。
「オセロ」は株式会社メガハウスの登録商標。このリーグでは一般名詞の「リバーシ」を使う。</p>
</footer>
{QR_DIALOG if live else ""}</body>
</html>
"""


EMPTY_TEXT = '<p class="empty">まだ総当たりの結果がありません。</p>'


def round_page_name(item: dict[str, Any]) -> str:
    """過去の回のページのファイル名。同じ commit で 2 回打つこともあるので、日時も入れる。"""
    stamp = re.sub(r"[^0-9]", "", item["date"])[:14]
    commit = re.sub(r"[^0-9a-f]", "", item["commit"].lower())[:SHORT_SHA]
    return f"round-{stamp}-{commit}.html"


def round_body(item: dict[str, Any], repo: str, replay: bool, label: str) -> str:
    """1 回分の順位表・対戦表・対局の一覧。対戦表の「勝-敗-分」から、同じページの棋譜へ飛べる。"""
    results = item["results"]
    replay_commit = item["commit"] if replay else None
    return "\n".join(
        [
            f'<p class="meta">{label}: {round_meta(item, repo, replay)}</p>',
            "<section>" + standings_section(results, repo) + "</section>",
            "<section>" + matrix_section(results, repo) + "</section>",
            "<section>" + games_section(results, repo, replay_commit=replay_commit, anchors=True) + "</section>",
        ]
    )


def past_section(history: dict[str, Any], repo: str, replay: bool) -> str:
    """過去の回 (最新の回のほか) の一覧。各回の表は、回ごとのページに分ける (全回を 1 ページに並べると数 MB になる)。"""
    past = history["rounds"][1:]
    if not past:
        return ""
    rows = []
    for item in past:
        top = ranking(item["results"])
        board = (
            f'<a href="{replay_href(item["commit"])}" title="この回の全局を盤で見る">▶ 盤</a>'
            if replay and can_replay(item["results"])
            else ""
        )
        rows.append(
            [
                f'<a href="{round_page_name(item)}">{escape(format_date(item["date"]))}</a>',
                commit_link(item["commit"], repo),
                escape(top[0]["name"]) if top else "—",
                str(len(item["results"]["games"])),
                board,
            ]
        )
    return "\n".join(
        [
            f'<h2 id="{PAST_ID}">過去の回</h2>',
            '<p class="note">管理者が順位表を更新するたびに、main の全員で総当たりをし直す。'
            f"新しい順に {len(past)} 回分。日時を押すと、その回の順位表・対戦表・対局の一覧を開く。</p>",
            table(["日時", "commit", "1 位", "局", ""], rows),
        ]
    )


def render_index(history: dict[str, Any], repo: str, replay: bool = False) -> str:
    """replay なら、盤で再生するページへのリンクを付ける (Pages に live/replay.html を置くとき)。"""
    if not history["rounds"]:
        return page("成績", "index.html", EMPTY_TEXT, repo, live=replay)
    body = round_body(history["rounds"][0], repo, replay, "最新の総当たり")
    past = past_section(history, repo, replay)
    if past:
        body += "\n<section>" + past + "</section>"
    return page("成績", "index.html", body, repo, live=replay)


def render_round(item: dict[str, Any], repo: str, replay: bool = False) -> str:
    """過去の 1 回分のページ。"""
    back = f'<p class="note"><a href="index.html#{PAST_ID}">← 過去の回の一覧へ</a></p>'
    body = back + "\n" + round_body(item, repo, replay, "この回の総当たり")
    return page(f"{format_date(item['date'])} の回", round_page_name(item), body, repo, live=replay)


HISTORY_REDIRECT = f"""<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0; url=index.html#{PAST_ID}">
<title>{SITE_TITLE}</title>
</head>
<body>
<p>履歴は、<a href="index.html#{PAST_ID}">成績のページの「過去の回」</a>に移った。</p>
</body>
</html>
"""


def live_current(url: str | None, run: int | None) -> dict[str, Any]:
    """live/current.json の中身。対局していなければ、どちらも None。形が違えば ValueError。"""
    if url is None and run is None:
        return {"url": None, "run": None}
    if url is None or run is None:
        raise ValueError("--live-url と --live-run は両方付ける")
    if LIVE_URL_PATTERN.fullmatch(url) is None:
        raise ValueError(f"ライブのサーバーの URL の形が違う: {url}")
    if run < 1:
        raise ValueError(f"実行の番号が違う: {run}")
    return {"url": url, "run": run}


def write_live_current(out: Path, url: str | None, run: int | None) -> None:
    """ライブのページが読む、ライブのサーバーの場所を書く。"""
    path = out / LIVE_CURRENT
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(live_current(url, run)) + "\n", encoding="utf-8")


def write_site(history: dict[str, Any], repo: str, out: Path, replay: bool = False) -> None:
    """replay なら、盤で再生するページとライブのページへのリンクを付ける。そのページ (live/) は、呼ぶ側が out に置く。"""
    out.mkdir(parents=True, exist_ok=True)
    (out / "index.html").write_text(render_index(history, repo, replay), encoding="utf-8")
    for item in history["rounds"][1:]:
        (out / round_page_name(item)).write_text(render_round(item, repo, replay), encoding="utf-8")
    (out / "history.html").write_text(HISTORY_REDIRECT, encoding="utf-8")
    (out / "history.json").write_text(json.dumps(history, ensure_ascii=False) + "\n", encoding="utf-8")
    (out / "style.css").write_text(STYLE_PATH.read_text(encoding="utf-8"), encoding="utf-8")
    (out / "replay.js").write_text(REPLAY_PATH.read_text(encoding="utf-8"), encoding="utf-8")
    (out / ".nojekyll").write_text("", encoding="utf-8")


def pages_url(repo: str) -> str:
    owner_name, name = repo.split("/", 1)
    return f"https://{owner_name.lower()}.github.io/{name}/"


def render_summary(item: dict[str, Any], repo: str) -> str:
    """Actions の Job summary に出す、最新の回の順位表 (Markdown)。"""
    results = item["results"]
    lines = [
        "## 総当たりの結果",
        "",
        f"{format_date(item['date'])} · commit `{item['commit'][:SHORT_SHA]}` · {len(results['games'])} 局。"
        f"詳しくは [成績のページ]({pages_url(repo)})。",
        "",
        "| 順位 | CPU | 局 | 勝 | 敗 | 分 | 勝ち点 | 勝率 | 石の差 |",
        "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for row in ranking(results):
        lines.append(
            f"| {row['rank']} | {escape_markdown(row['name'])} | {row['games']} | {row['wins']} | {row['losses']} "
            f"| {row['draws']} | {row['points']:g} | {rate(row)} | {row['disc_diff']:+d} |"
        )
    references = sorted(player_rows(results, "reference"), key=lambda r: r["name"])
    if references:
        lines += ["", "参考の相手 (順位は付けない)", "", "| 相手 | 局 | 勝 | 敗 | 分 | 石の差 |", "| --- | ---: | ---: | ---: | ---: | ---: |"]
        lines += [
            f"| {escape_markdown(row['name'])} | {row['games']} | {row['wins']} | {row['losses']} | {row['draws']} "
            f"| {row['disc_diff']:+d} |"
            for row in references
        ]
    return "\n".join(lines) + "\n"


PREVIEW_COMMIT = "0" * 40
PREVIEW_REPO = "tommie-jp/verilog-reversi-league"


def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_history(args: argparse.Namespace) -> dict[str, Any]:
    """結果が main の entries/ どおりの総当たりかを確かめてから、前回までの履歴に足す。"""
    results = load(args.results)
    audit_round_robin(
        results,
        [cpu.full_name for cpu in all_active_cpus()],
        [REFERENCE_PREFIX + key for key in REFERENCE_OPPONENTS],
    )
    return add_round(load_history(args.previous), make_round(args.commit, args.date, results))


def preview_history(args: argparse.Namespace) -> dict[str, Any]:
    """手元の結果の 1 回分だけの履歴を作る。総当たりかどうかは確かめない。"""
    one_round = make_round(args.commit or PREVIEW_COMMIT, args.date or now_utc(), load(args.results))
    return add_round(empty_history(), one_round)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="成績と履歴のページを作る")
    parser.add_argument("command", choices=["build", "rebuild", "preview"])
    parser.add_argument("--results", type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--commit")
    parser.add_argument("--date")
    parser.add_argument("--repo", default=PREVIEW_REPO)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--summary", type=Path, help="順位表の Markdown を足すファイル ($GITHUB_STEP_SUMMARY)")
    parser.add_argument("--live-url", help="rebuild: ライブのサーバーの URL (cloudflared のクイックトンネル)")
    parser.add_argument("--live-run", type=int, help="rebuild: 対局している Actions の実行の番号")
    args = parser.parse_args(argv)

    if args.command == "build" and not (args.previous and args.commit and args.date):
        parser.error("build には --previous・--commit・--date が要ります")
    if args.command == "rebuild" and (args.results or args.summary or args.commit or args.date):
        parser.error("rebuild は --results・--summary・--commit・--date と一緒に使えません")
    if args.command != "rebuild" and not args.results:
        parser.error(f"{args.command} には --results が要ります")
    if args.command != "rebuild" and (args.live_url or args.live_run is not None):
        parser.error("--live-url と --live-run は rebuild と一緒に使ってください")
    if not REPO_PATTERN.fullmatch(args.repo):
        print(f"エラー: --repo の形が違う: {args.repo}", file=sys.stderr)
        return 1
    try:
        if args.command == "build":
            history = build_history(args)
        elif args.command == "rebuild":
            # --previous のファイルが無ければ、空の履歴で作る (初回の順位表を打っている最中)
            history = load_history(args.previous) if args.previous else empty_history()
        else:
            history = preview_history(args)
        current = live_current(args.live_url, args.live_run)
    except (ResultsError, AuditError, HistoryError, ValueError) as error:
        print(f"エラー: {error}", file=sys.stderr)
        return 1
    # 盤で再生するページとライブのページは、Pages に出すときだけ league.yml が置く。手元の preview には無い
    for_pages = args.command != "preview"
    write_site(history, args.repo, args.out, replay=for_pages)
    if for_pages:
        write_live_current(args.out, current["url"], current["run"])
    if args.summary:
        with args.summary.open("a", encoding="utf-8") as summary:
            summary.write(render_summary(history["rounds"][0], args.repo))
    print(f"{args.out} に {len(history['rounds'])} 回分の履歴でページを作った", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
