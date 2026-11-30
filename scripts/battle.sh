#!/usr/bin/env bash
# 投稿の PR の対戦 (CI の battle) と同じ対局を、手元で打たせる。push も PR も要らない。
#   - いつも CI と同じ版の道具 (scripts/in-ci-env.sh の Docker のコンテナ) の中で動かす
#   - 打つ相手は CI と同じ決め方: league.toml の [battle] opponents = "own" なら自分の CPU どうしだけ、
#     書かなければ参考の相手・main にいる全員の CPU・自分の CPU どうし
#   - 考える時間はクロック数で数えるので、結果は CI と同じになる
#   - 打っている最中は、1 分ごとに進み具合の表を表示する
#
# 使い方: scripts/battle.sh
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

if [[ -z "${IN_CI_ENV:-}" ]]; then
    (($# == 0)) || die "使い方: scripts/battle.sh"
    exec "$here/in-ci-env.sh" scripts/battle.sh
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
echo "== 対戦に出す CPU をプログラムにする"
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
echo "== 対局 (進み具合: $progress、ページ: $out/site/index.html)"
python3 -m league.run "${challengers[@]}" "$scope_option" --jobs "$(nproc)" --build "$BUILD_DIR" \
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
