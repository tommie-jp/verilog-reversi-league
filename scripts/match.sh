#!/usr/bin/env bash
# ⑤ 自分の CPU を、手元で参考の相手と打たせる。黒と白を入れ替えて 2 局ずつ打つ。
# CI の対戦と同じ審判 (league/referee.py) とテストベンチを使う。
#
# 使い方: scripts/match.sh [-o 相手] [-s 開始局面のファイル] [CPU 名...]
#   CPU 名を省くと、league.toml で active = true の CPU を全部打たせる。
#   相手は ref/random (でたらめ)・ref/greedy (欲張り) など。-o を省くと参考の相手の全員。
#   -o は何回でも書ける。
#   -s を付けると、ファイルの開始局面の 1 つずつから 2 局ずつ打たせる (強さを比べるとき用)。
#   打つ全員が RUP の BO を受け取れなければならない。ファイルは python3 -m league.openings で作れる。
# 結果の表を表示し、build/<ID>/match.json にも残す。棋譜には、手ごとの考える時間も残る。
#
# 制限時間は 1 手 1 分 (27 MHz で 16.2 億クロック)。シミュレーションの 1 分は、実時間でも 1 分ほどかかる。
# 環境変数 MAX_CLOCKS で、1 手のクロック数の上限を変えられる (試すときに短くする)。
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

usage="使い方: scripts/match.sh [-o 相手] [-s 開始局面のファイル] [CPU 名...]"
opponents=()
openings=()
while getopts "o:s:" opt; do
    case "$opt" in
    o) opponents+=(--opponent "$OPTARG") ;;
    s)
        [[ -f "$OPTARG" ]] || die "開始局面のファイルがありません: $OPTARG"
        openings=(--openings "$(realpath "$OPTARG")")
        ;;
    *) die "$usage" ;;
    esac
done
shift $((OPTIND - 1))

cd_repo_root
require_cmd python3
id=$(resolve_id)
mapfile -t cpus < <(resolve_cpus "$id" "$@")
((${#cpus[@]} > 0)) || die "打たせる CPU がありません"

"$here/build.sh" "${cpus[@]}"

challengers=()
for cpu in "${cpus[@]}"; do
    challengers+=(--challenger "$id/$cpu")
done

result="$BUILD_DIR/$id/match.json"
echo "== 対局"
limit=()
if [[ -n "${MAX_CLOCKS:-}" ]]; then
    [[ "$MAX_CLOCKS" =~ ^[1-9][0-9]*$ ]] || die "MAX_CLOCKS には正の整数を渡してください: $MAX_CLOCKS"
    limit=(--max-clocks "$MAX_CLOCKS")
fi
python3 -m league.run "${challengers[@]}" "${opponents[@]}" "${openings[@]}" "${limit[@]}" --build "$BUILD_DIR" --output "$result"
echo
python3 -m league.results markdown "$result"

# 違反 (合法でない手・書式の違反・時間切れ・応答なし) で負けた局があれば失敗にする
if ! python3 - "$result" <<'EOF'; then
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    data = json.load(f)
challengers = set(data["challengers"])
bad = [
    g for g in data["games"]
    if g["reason"] not in ("normal", "resign")
    and (g["black"] if g["winner"] == "white" else g["white"]) in challengers
]
sys.exit(1 if bad else 0)
EOF
    die "違反で負けた局があります。上の表の「終わり方」を見て直してください"
fi
echo "match: OK (違反なし)"
