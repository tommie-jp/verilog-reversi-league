#!/usr/bin/env bash
# ④ CPU の Verilog を lint にかける。
#   1. Verilator の lint (-Wall)。警告も失敗として扱う
#   2. シミュレーションの外に触れる書き方 ($system・$fopen・$c・DPI・`include など) を使っていないか
#
# 使い方: scripts/lint.sh [CPU 名...]
#   CPU 名を省くと、league.toml で active = true の CPU を全部見る。
# 通れば 0、通らなければ 1 で終わる。
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cd_repo_root
require_cmd verilator
require_cmd python3
id=$(resolve_id)
mapfile -t cpus < <(resolve_cpus "$id" "$@")
((${#cpus[@]} > 0)) || die "lint にかける CPU がありません"

for cpu in "${cpus[@]}"; do
    mapfile -t sources < <(list_sources "$id" "$cpu")

    echo "== $id/$cpu: Verilator の lint"
    if ! verilator --lint-only -Wall --top-module "$TOP_MODULE" "${sources[@]}"; then
        die "$id/$cpu が Verilator の lint に通りません。上の表示の %Error・%Warning の行を直してください"
    fi

    echo "== $id/$cpu: 禁止の書き方"
    if ! python3 -m league.vcheck "${sources[@]}"; then
        die "$id/$cpu で、上の行の書き方は使えません。消してください"
    fi
done

echo "lint: OK"
