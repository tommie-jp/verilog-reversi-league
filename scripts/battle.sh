#!/usr/bin/env bash
# 投稿の PR の対戦 (CI の battle) と同じ対局を、手元で打たせる。push も PR も要らない。
#   - いつも CI と同じ版の道具 (scripts/in-ci-env.sh の Docker のコンテナ) の中で動かす
#   - 打つ相手は CI と同じ決め方: league.toml の [battle] opponents = "own" なら自分の CPU どうしだけ、
#     書かなければ参考の相手・main にいる全員の CPU・自分の CPU どうし
#   - CPU 名を渡すと、その CPU だけを打たせる (省くと league.toml で active = true の CPU を全部)
#   - 考える時間の上限は、既定で 1 手 1 秒に短くする (早く終わる。CI の対局も 1 手 1 秒)。短くできるのは、reversi_top に
#     パラメータ THINK_CLOCKS (考える時間の上限のクロック数) を持つ CPU だけ。持たない CPU はそのまま打つ
#   - -t ci なら CPU の設定のまま打つ (順位表を think_seconds=cpu で動かしたときと同じ)。
#     考える時間はクロック数で数えるので、同じ持ち時間なら結果は CI と同じになる
#   - 持ち時間が 60 秒以上なら、時間切れの線 (CI では 1 手 1 分) を「持ち時間 + 30 秒」に広げる
#   - 打っている最中は、1 分ごとに進み具合の表と、推定終了時刻を表示する
#   - 進み具合のページを http://localhost:8765/ に出す (局ごとの盤・持ち時間・優勢ゲージ・推定終了時刻)。
#     手が進むたびに、サーバー (live/server/main.ts) が WebSocket でブラウザへ押し出して書き換わる。
#     ページは live/ の Vite で作る (最初の 1 回は npm ci で道具を入れる)。TypeScript をそのまま実行できる
#     Node (22.18 以上) と npm が要る。無ければ、ページは出さずに対局だけする
#   - ページで 1 手の持ち時間を選んで「リセットして打ち直す」を押すと (確認のモーダルが出る)、
#     打っている局を止め、その持ち時間で CPU を作り直して、すべての局を最初から打ち直す。
#     対局が終わっても、ページから打ち直せるように待つ (やめるときは Ctrl-C)。-q なら終わったらやめる
#
# 使い方: scripts/battle.sh [-t 秒|ci] [-p ポート] [-q] [CPU 名...]
#   -t 秒       1 手に考える時間の上限 (1〜79 秒)。省くと 1
#   -t ci       CPU の設定のまま
#   -p ポート   進み具合のページのポート。省くと 8765
#   -q          対局が終わったら、ページからの打ち直しを待たずにやめる
#
# 持ち時間の上限が 79 秒なのは、パラメータ THINK_CLOCKS が 32 ビットの符号付き整数だから
# (27 MHz で 79 秒は 21.33 億クロック。80 秒の 21.6 億は溢れる)。
#
# 結果は build-ci-env/<ID>/battle/ に置く:
#   results.json       結果。1 局終わるたびに、そこまでの分を書く
#   progress.jsonl     1 手ごとの進み具合。別の端末で python3 -m league.progress <このファイル> でも見られる
#   site/index.html    Pages の成績・履歴と同じ形のページ (順位表・対戦表・棋譜)。1 分ごとに作り直す
#   restart-request    ページからの打ち直しの頼み (サーバーが書き、このスクリプトが読んで消す)
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

readonly REPORT_SECONDS=60
readonly CLOCK_HZ=27000000
readonly DEFAULT_THINK_SECONDS=1
readonly MAX_THINK_SECONDS=79
# CI の時間切れの線 (1 手 1 分)。持ち時間がこれ以上なら、時間切れの線を広げる
readonly MOVE_LIMIT_SECONDS=60
readonly LIMIT_MARGIN_SECONDS=30
readonly DEFAULT_PORT=8765
readonly USAGE="使い方: scripts/battle.sh [-t 秒|ci] [-p ポート] [-q] [CPU 名...]"

# 1 手の持ち時間として正しいか (ci か 1〜MAX_THINK_SECONDS の整数)
is_valid_think() {
    [[ "$1" == ci ]] || { [[ "$1" =~ ^[1-9][0-9]?$ ]] && (($1 <= MAX_THINK_SECONDS)); }
}

think_text() {
    if [[ "$1" == ci ]]; then echo "CPU の設定のまま"; else echo "1 手 $1 秒"; fi
}

think="$DEFAULT_THINK_SECONDS"
port="$DEFAULT_PORT"
quit_when_done=0
while getopts "t:p:q" opt; do
    case "$opt" in
    t) think="$OPTARG" ;;
    p) port="$OPTARG" ;;
    q) quit_when_done=1 ;;
    *) die "$USAGE" ;;
    esac
done
shift $((OPTIND - 1))
is_valid_think "$think" || die "-t には 1〜$MAX_THINK_SECONDS の秒数か ci を渡してください: $think"

if ! [[ "$port" =~ ^[1-9][0-9]{3,4}$ ]] || ((port > 65535)); then
    die "-p には 1000〜65535 のポートを渡してください: $port"
fi

# ---- コンテナの外 ----
# 進み具合のページのサーバーを立ててから、コンテナの中で自分を実行し直す。
# コンテナにはネットワークを渡さないので、サーバーは外で動かし、進み具合のファイルを見張らせる。
# ページからの打ち直しの頼み (restart-request) も外で見張り、来たらコンテナを止めて打ち直す
if [[ -z "${IN_CI_ENV:-}" ]]; then
    cd_repo_root
    require_cmd docker
    id=$(resolve_id)
    out_dir="$CI_BUILD_DIR/$id/battle"
    control="$out_dir/restart-request"
    container="verilog-reversi-battle-$id"
    mkdir -p "$out_dir"
    rm -f "$control"

    server_pid=""
    # trap から呼ぶ
    # shellcheck disable=SC2329
    clean_up() {
        [[ -z "$server_pid" ]] || kill "$server_pid" 2>/dev/null || true
        docker kill "$container" >/dev/null 2>&1 || true
    }
    trap clean_up EXIT

    # 頼みのファイルから持ち時間を取り出して消す。形が違えば知らせて、失敗を返す
    take_request() {
        local value
        value=$(head -c 16 "$control" 2>/dev/null | tr -d '\r\n ' || true)
        rm -f "$control"
        if is_valid_think "$value"; then
            printf '%s\n' "$value"
            return 0
        fi
        echo "打ち直しの頼みの形が違うので、無視する: $value" >&2
        return 1
    }

    # 進み具合のページ (live/) を Vite で作る。道具 (node_modules) が無いか古ければ、先に npm ci で入れる。
    # 版を上げない build:page を使う (版は、ページを直した人が npm run build で上げる)
    prepare_live_page() {
        command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || return 1
        node -e 'process.exit(process.features.typescript ? 0 : 1)' 2>/dev/null || return 1
        if [[ ! -f live/node_modules/.package-lock.json || live/package-lock.json -nt live/node_modules/.package-lock.json ]]; then
            echo "== 進み具合のページの道具を入れる (live/ で npm ci)"
            npm ci --prefix live --no-fund --no-audit --loglevel=error >/dev/null || return 1
        fi
        echo "== 進み具合のページを作る (live/ で npm run build:page)"
        npm --prefix live run --silent build:page >/dev/null || return 1
    }

    keep_waiting=0
    if prepare_live_page; then
        node live/server/main.ts "$out_dir/progress.jsonl" "$port" "$control" &
        server_pid=$!
        echo "== 進み具合のページ (盤・持ち時間・優勢ゲージ・推定終了時刻・打ち直し): http://localhost:$port/"
        ((quit_when_done)) || keep_waiting=1
    else
        echo "進み具合のページを作れないので、ページは出さずに対局だけします" >&2
        echo "(TypeScript をそのまま実行できる Node 22.18 以上と npm が要る。live/ で npm ci と npm run build:page を試す)" >&2
    fi

    while true; do
        docker rm -f "$container" >/dev/null 2>&1 || true
        CONTAINER_NAME="$container" ME="$id" "$here/in-ci-env.sh" scripts/battle.sh -t "$think" "$@" &
        run_pid=$!
        next=""
        while kill -0 "$run_pid" 2>/dev/null; do
            if [[ -f "$control" ]] && next=$(take_request); then
                break
            fi
            sleep 1
        done
        if [[ -z "$next" ]]; then
            status=0
            wait "$run_pid" || status=$?
            ((keep_waiting)) || exit "$status"
            echo
            echo "== 対局は終わった。ページの「リセットして打ち直す」で、もう一度打てる。やめるときは Ctrl-C"
            until [[ -f "$control" ]] && next=$(take_request); do
                sleep 1
            done
        else
            docker kill "$container" >/dev/null 2>&1 || true
            wait "$run_pid" 2>/dev/null || true
        fi
        echo
        echo "== リセット: $(think_text "$next")で、すべての局を最初から打ち直す"
        think="$next"
    done
fi

# ---- コンテナの中 ----
cd_repo_root
require_cmd python3
id=$(resolve_id)

echo "== 設定: entries/$id/league.toml"
python3 -m league.entries check "$id" || die "entries/$id/league.toml を直してください"
scope=$(python3 -m league.entries opponents "$id")
mapfile -t cpus < <(resolve_cpus "$id" "$@")
((${#cpus[@]} > 0)) || die "打たせる CPU がありません"

# opponents = "own" なら自分の CPU どうしだけで打つので、自分の CPU だけを作る
if [[ "$scope" == own ]]; then
    ((${#cpus[@]} >= 2)) || die "opponents = \"own\" なので、自分の CPU どうしで打つ。CPU を 2 つ以上選んでください"
    all=("${cpus[@]/#/$id/}")
    scope_option=--only-challengers
else
    mapfile -t all < <(python3 -m league.entries all-active)
    scope_option=--all-opponents
fi
limit_option=()
if [[ "$think" == ci ]]; then
    echo "== 対戦に出す CPU をプログラムにする (考える時間は CPU の設定のまま。CI の 1 手 1 秒とは違う手になる)"
    unset THINK_CLOCKS
    think_option=()
else
    echo "== 対戦に出す CPU をプログラムにする (考える時間の上限は 1 手 $think 秒。CI は 1 手 1 秒)"
    export THINK_CLOCKS=$((think * CLOCK_HZ))
    think_option=(--think-seconds "$think")
    if ((think >= MOVE_LIMIT_SECONDS)); then
        limit=$((think + LIMIT_MARGIN_SECONDS))
        echo "== 持ち時間が $MOVE_LIMIT_SECONDS 秒以上なので、時間切れの線を $limit 秒に広げる (CI では $MOVE_LIMIT_SECONDS 秒)"
        limit_option=(--max-clocks $((limit * CLOCK_HZ)))
    fi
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
python3 -m league.run "${challengers[@]}" "$scope_option" "${think_option[@]}" "${limit_option[@]}" \
    --jobs "$(nproc)" --build "$BUILD_DIR" --progress "$progress" --output "$results" &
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
