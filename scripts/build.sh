#!/usr/bin/env bash
# CPU の Verilog と、テストベンチ (harness/harness.cpp) を Verilator でプログラムにする。
# できたプログラムは build/<ID>/<CPU 名>/Vreversi_top。審判から見ると、標準入出力で RUP を話す。
#
# 使い方: scripts/build.sh [CPU 名...]
#   CPU 名を省くと、league.toml で active = true の CPU を全部作る。
#   環境変数 BUILD_ID を付けると、自分以外の ID の CPU を作る (CI で全員の CPU を作るとき)。
#   環境変数 THINK_CLOCKS を付けると、reversi_top のパラメータ THINK_CLOCKS (考える時間の上限のクロック数) を
#   その値にして作る (scripts/battle.sh が、手元の対戦を短くするのに使う)。このパラメータの無い CPU はそのまま作る。
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cd_repo_root
require_cmd verilator
if [[ -n "${BUILD_ID:-}" ]]; then
    id=$(ME="$BUILD_ID" resolve_id)
else
    id=$(resolve_id)
fi
mapfile -t cpus < <(resolve_cpus "$id" "$@")
((${#cpus[@]} > 0)) || die "作る CPU がありません"

if [[ -n "${THINK_CLOCKS:-}" ]]; then
    [[ "$THINK_CLOCKS" =~ ^[1-9][0-9]*$ ]] || die "THINK_CLOCKS には正の整数を渡してください: $THINK_CLOCKS"
fi

for cpu in "${cpus[@]}"; do
    mapfile -t sources < <(list_sources "$id" "$cpu")
    params=()
    if [[ -n "${THINK_CLOCKS:-}" ]]; then
        if grep -Eq 'parameter[^;]*\bTHINK_CLOCKS\b' "entries/$id/$cpu/src/$TOP_MODULE.v" 2>/dev/null; then
            params=("-GTHINK_CLOCKS=$THINK_CLOCKS")
            echo "== $id/$cpu: 考える時間の上限を $THINK_CLOCKS クロックにする"
        else
            echo "== $id/$cpu: パラメータ THINK_CLOCKS が無いので、考える時間は変えない"
        fi
    fi
    out="$BUILD_DIR/$id/$cpu"
    mkdir -p "$out"
    echo "== $id/$cpu: Verilator でプログラムにする"
    if ! verilator --cc --exe --build -j 0 -O2 -Wno-fatal --quiet \
        --top-module "$TOP_MODULE" "${params[@]}" -Mdir "$out" -o Vreversi_top \
        harness/harness.cpp "${sources[@]}" >"$out/build.log" 2>&1; then
        cat "$out/build.log" >&2
        die "$id/$cpu をプログラムにできません。上の表示を見てください"
    fi
    echo "できた: $out/Vreversi_top"
done
