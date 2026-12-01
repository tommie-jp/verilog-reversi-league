#!/usr/bin/env bash
# GitHub Pages と同じページ (成績・履歴・再生・ライブ) を手元で作って配る。push も順位表も要らない。
#   - 履歴は、いま Pages に出ている history.json を取ってくる (-H で手元のファイルも使える)
#   - 成績と履歴のページは league.site rebuild で、再生とライブのページは live/ の Vite で、いまの作業の中身から作る
#     (Pages に出す CI の pages.yml・league.yml と同じ作り方)
#   - http://localhost:<ポート>/ で配る。Windows の WSL で動かしても、Windows のブラウザでそのまま開ける
#   - -t を付けると、cloudflared のクイックトンネルで外に出し、https://<名前>.trycloudflare.com で開ける
#     (iPhone などの実機で試す)。URL を知っている人なら誰でも開けるので、試し終わったら Ctrl-C で止める
#
# 使い方: scripts/pages-preview.sh [-p ポート] [-t] [-H history.json] [-n]
#   -p ポート        配るポート。省くと 8800
#   -t               cloudflared のクイックトンネルで外にも出す (cloudflared が要る)
#   -H ファイル      Pages の代わりに、手元の history.json を使う
#   -n               作るだけで配らない (build/pages/ にできる)
#
# 要るもの: python3・Node (22.18 以上) と npm・curl。-t なら cloudflared
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

readonly OUT_DIR="build/pages"
readonly PAGES_URL="https://${UPSTREAM_REPO%%/*}.github.io/${UPSTREAM_REPO#*/}"
readonly MAX_HISTORY_BYTES=20000000

port=8800
use_tunnel=false
history_file=""
serve=true

usage() {
    sed -n '/^# 使い方:/,/^# 要るもの:/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 2
}

while getopts "p:tH:nh" opt; do
    case "$opt" in
    p) port="$OPTARG" ;;
    t) use_tunnel=true ;;
    H) history_file="$OPTARG" ;;
    n) serve=false ;;
    *) usage ;;
    esac
done
shift $((OPTIND - 1))
(($# == 0)) || usage
if ! [[ "$port" =~ ^[0-9]{4,5}$ ]] || ((port < 1024 || port > 65535)); then
    die "ポートは 1024〜65535 の数で: $port"
fi
[[ -z "$history_file" || -f "$history_file" ]] || die "履歴のファイルがありません: $history_file"
[[ -n "$history_file" ]] && history_file=$(realpath "$history_file")

cd_repo_root
require_cmd python3
require_cmd npm
require_cmd curl
$use_tunnel && require_cmd cloudflared

work=$(mktemp -d)
pids=()
cleanup() {
    for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
    rm -rf "$work"
}
trap cleanup EXIT

if [[ -z "$history_file" ]]; then
    echo "== Pages の履歴を取ってくる ($PAGES_URL/history.json)"
    history_file="$work/history.json"
    curl -fsS -L --proto '=https' --max-redirs 3 --max-time 60 --max-filesize "$MAX_HISTORY_BYTES" \
        -H 'Cache-Control: no-cache' -o "$history_file" "$PAGES_URL/history.json?t=$(date +%s)" ||
        die "Pages の履歴を取れません。-H で手元の history.json を渡してください"
fi

echo "== 成績と履歴のページを作る ($OUT_DIR)"
rm -rf "$OUT_DIR"
python3 -m league.site rebuild --previous "$history_file" --repo "$UPSTREAM_REPO" --out "$OUT_DIR"

echo "== 再生とライブのページを作る (live/ で npm run build:page)"
if [[ ! -f live/node_modules/.package-lock.json || live/package-lock.json -nt live/node_modules/.package-lock.json ]]; then
    npm ci --prefix live --no-fund --no-audit --loglevel=error >/dev/null
fi
npm run --prefix live build:page --silent >/dev/null
cp live/dist/replay.html live/dist/action.html "$OUT_DIR/live/"
cp -r live/dist/assets "$OUT_DIR/live/"

if ! $serve; then
    echo "できた: $OUT_DIR/index.html"
    exit 0
fi

python3 -m http.server "$port" --bind 127.0.0.1 --directory "$OUT_DIR" >"$work/http.log" 2>&1 &
pids+=("$!")
sleep 1
kill -0 "${pids[0]}" 2>/dev/null || die "ポート $port で配れません (使われていないか確かめるか、-p で変える)"
echo
echo "配っている: http://localhost:$port/  (再生: http://localhost:$port/live/replay.html)"

if $use_tunnel; then
    echo "== トンネルを張る (cloudflared)"
    cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$port" >"$work/tunnel.log" 2>&1 &
    pids+=("$!")
    url=""
    for _ in $(seq 30); do
        url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$work/tunnel.log" | head -n 1 || true)
        [[ -n "$url" ]] && break
        sleep 1
    done
    [[ -n "$url" ]] || die "トンネルを張れません: $(tail -n 5 "$work/tunnel.log")"
    echo "外から開ける: $url/  (再生: $url/live/replay.html、ライブ: $url/live/action.html)"
    echo "(張った直後は DNS が広まるまで、1 分ほど開けないことがある。ページの QR ボタンで、この URL の QR コードが出る)"
fi
echo "やめるときは Ctrl-C"
wait "${pids[0]}"
