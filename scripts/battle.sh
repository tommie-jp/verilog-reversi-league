#!/usr/bin/env bash
# 投稿の PR の対戦 (CI の battle) と同じ対局を、手元で打たせる。push も PR も要らない。
#   - いつも CI と同じ版の道具 (scripts/in-ci-env.sh の Docker のコンテナ) の中で動かす
#   - 打つ相手は CI と同じ決め方: league.toml の [battle] opponents = "own" なら自分の CPU どうしだけ、
#     書かなければ参考の相手・main にいる全員の CPU・自分の CPU どうし
#   - 考える時間の上限は、既定で 1 手 1 秒に短くする (早く終わる)。短くできるのは、reversi_top に
#     パラメータ THINK_CLOCKS (考える時間の上限のクロック数) を持つ CPU だけ。持たない CPU はそのまま打つ
#   - -t ci なら CPU の設定のまま打つ。考える時間はクロック数で数えるので、結果は CI と同じになる
#   - 打っている最中は、1 分ごとに進み具合の表と、終わる時刻の見込みを表示する
#   - 進み具合のページを http://localhost:8765/ に出す (局ごとの盤・手数・石の数・読みの深さ・推定終了時刻)。
#     手が進むたびに、サーバー (league/live_server.mts) が WebSocket でブラウザへ押し出して書き換わる。
#     TypeScript をそのまま実行できる Node (22.18 以上) が要る。無ければ、ページは出さずに対局だけする
#
# 使い方: scripts/battle.sh [-t 秒|ci] [-p ポート]
#   -t 秒       1 手に考える時間の上限 (秒)。省くと 1
#   -t ci       CPU の設定のまま (CI と同じ)
#   -p ポート   進み具合のページのポート。省くと 8765
#
# 結果は build-ci-env/<ID>/battle/ に置く:
#   results.json       結果。1 局終わるたびに、そこまでの分を書く
#   progress.jsonl     1 手ごとの進み具合。別の端末で python3 -m league.progress <このファイル> でも見られる
#   site/index.html    Pages の成績・履歴と同じ形のページ (順位表・対戦表・棋譜)。1 分ごとに作り直す
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

readonly REPORT_SECONDS=60
readonly CLOCK_HZ=27000000
readonly DEFAULT_THINK_SECONDS=1
readonly DEFAULT_PORT=8765
readonly USAGE="使い方: scripts/battle.sh [-t 秒|ci] [-p ポート]"

think="$DEFAULT_THINK_SECONDS"
port="$DEFAULT_PORT"
while getopts "t:p:" opt; do
    case "$opt" in
    t) think="$OPTARG" ;;
    p) port="$OPTARG" ;;
    *) die "$USAGE" ;;
    esac
done
shift $((OPTIND - 1))
(($# == 0)) || die "$USAGE"
[[ "$think" == ci || "$think" =~ ^[1-9][0-9]?$ ]] || die "-t には 1〜99 の秒数か ci を渡してください: $think"

if ! [[ "$port" =~ ^[1-9][0-9]{3,4}$ ]] || ((port > 65535)); then
    die "-p には 1000〜65535 のポートを渡してください: $port"
fi

# コンテナの外: 進み具合のページのサーバーを立ててから、コンテナの中で自分を実行し直す。
# コンテナにはネットワークを渡さないので、サーバーは外で動かし、進み具合のファイルを見張らせる
if [[ -z "${IN_CI_ENV:-}" ]]; then
    cd_repo_root
    id=$(resolve_id)
    server_pid=""
    # trap から呼ぶ
    # shellcheck disable=SC2329
    stop_server() {
        [[ -z "$server_pid" ]] || kill "$server_pid" 2>/dev/null || true
    }
    trap stop_server EXIT
    if command -v node >/dev/null 2>&1 && node -e 'process.exit(process.features.typescript ? 0 : 1)' 2>/dev/null; then
        node league/live_server.mts "$CI_BUILD_DIR/$id/battle/progress.jsonl" "$port" &
        server_pid=$!
        echo "== 進み具合のページ (盤・持ち時間・優勢ゲージ・推定終了時刻): http://localhost:$port/"
    else
        echo "TypeScript を実行できる Node (22.18 以上) が無いので、進み具合のページは出しません" >&2
    fi
    ME="$id" "$here/in-ci-env.sh" scripts/battle.sh -t "$think"
    exit
fi

cd_repo_root
require_cmd python3
id=$(resolve_id)

echo "== 設定: entries/$id/league.toml"
python3 -m league.entries check "$id" || die "entries/$id/league.toml を直してください"
scope=$(python3 -m league.entries opponents "$id")
mapfile -t cpus < <(python3 -m league.entries active "$id")
((${#cpus[@]} > 0)) || die "entries/$id/league.toml に active = true の CPU がありません"

# opponents = "own" なら自分の CPU どうしだけで打つので、自分の CPU だけを作る
if [[ "$scope" == own ]]; then
    all=("${cpus[@]/#/$id/}")
    scope_option=--only-challengers
else
    mapfile -t all < <(python3 -m league.entries all-active)
    scope_option=--all-opponents
fi
if [[ "$think" == ci ]]; then
    echo "== 対戦に出す CPU をプログラムにする (考える時間は CPU の設定のまま。CI と同じ)"
    unset THINK_CLOCKS
    think_option=()
else
    echo "== 対戦に出す CPU をプログラムにする (考える時間の上限は 1 手 $think 秒。CI の結果とは違う手になる)"
    export THINK_CLOCKS=$((think * CLOCK_HZ))
    think_option=(--think-seconds "$think")
fi
for name in "${all[@]}"; do
    BUILD_ID="${name%%/*}" "$here/build.sh" "${name#*/}"
done

out="$BUILD_DIR/$id/battle"
results="$out/results.json"
progress="$out/progress.jsonl"
mkdir -p "$out"
rm -f "$results" "$progress"

# 途中までの結果でも、Pages と同じ形のページにする。まだ 1 局も終わっていなければ何もしない
make_site() {
    [[ -f "$results" ]] || return 0
    python3 -m league.site preview --results "$results" --out "$out/site" \
        --commit "$(git rev-parse HEAD 2>/dev/null || true)" 2>/dev/null ||
        echo "ページを作れません: $out/site" >&2
}

challengers=()
for cpu in "${cpus[@]}"; do
    challengers+=(--challenger "$id/$cpu")
done
echo "== 対局 (進み具合のファイル: $progress、終わった局の棋譜のページ: $out/site/index.html)"
python3 -m league.run "${challengers[@]}" "$scope_option" "${think_option[@]}" --jobs "$(nproc)" --build "$BUILD_DIR" \
    --progress "$progress" --output "$results" &
run_pid=$!

# 対局が終わるまで、REPORT_SECONDS 秒ごとに進み具合を表示し、ページを作り直す
while kill -0 "$run_pid" 2>/dev/null; do
    for ((waited = 0; waited < REPORT_SECONDS; waited++)); do
        kill -0 "$run_pid" 2>/dev/null || break
        sleep 1
    done
    echo
    echo "-- $(date '+%H:%M:%S')"
    python3 -m league.progress "$progress" || true
    make_site
done
wait "$run_pid" || die "対局が途中で止まりました"

make_site
echo
python3 -m league.results markdown "$results"
echo "battle: 終わり。結果は $results、ページは $out/site/index.html"
