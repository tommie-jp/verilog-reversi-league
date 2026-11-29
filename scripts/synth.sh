#!/usr/bin/env bash
# ⑥ CPU の Verilog を Yosys で Gowin 向けに合成し、LUT とブロック RAM の数が Tang Nano 9K に収まるかを確かめる。
# Yosys の版で stat の表示の形が変わるので、合成結果の JSON から LUT1〜LUT4 とブロック RAM を数える。
# 27 MHz のタイミング (配置配線) はまだ確かめない。
#
# 使い方: scripts/synth.sh [CPU 名...]
#   CPU 名を省くと、league.toml で active = true の CPU を全部見る。
# 収まれば 0、収まらなければ 1 で終わる。合成の途中のファイルは一時ディレクトリに作り、最後に消す。
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Tang Nano 9K (GW1NR-9) の LUT の数。試験のときだけ環境変数で小さくできる。
readonly LUT_LIMIT="${LUT_LIMIT:-8640}"
# Tang Nano 9K のブロック RAM (BSRAM、1 個 18 K ビット) の数
readonly BSRAM_LIMIT="${BSRAM_LIMIT:-26}"

cd_repo_root
require_cmd yosys
require_cmd python3
id=$(resolve_id)
mapfile -t cpus < <(resolve_cpus "$id" "$@")
((${#cpus[@]} > 0)) || die "合成する CPU がありません"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for cpu in "${cpus[@]}"; do
    mapfile -t sources < <(list_sources "$id" "$cpu")

    echo "== $id/$cpu: Yosys で合成"
    if ! yosys -q -l "$work/yosys.log" -p "synth_gowin -top $TOP_MODULE -json $work/top.json" "${sources[@]}"; then
        die "$id/$cpu を合成できません。上の ERROR の行を直してください"
    fi

    read -r luts bsrams < <(python3 - "$work/top.json" "$TOP_MODULE" <<'EOF'
import json
import sys

LUT_TYPES = ("LUT1", "LUT2", "LUT3", "LUT4")
BSRAM_TYPES = ("SP", "SPX9", "SDPB", "SDPX9B", "DPB", "DPX9B", "DP", "DPX9", "pROM", "pROMX9")

path, top = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8") as f:
    types = [c["type"] for c in json.load(f)["modules"][top]["cells"].values()]
print(sum(t in LUT_TYPES for t in types), sum(t in BSRAM_TYPES for t in types))
EOF
    )

    echo "LUT: $luts / $LUT_LIMIT"
    if ((luts > LUT_LIMIT)); then
        die "$id/$cpu の LUT が $LUT_LIMIT 個を超えています。回路を小さくしてください"
    fi
    echo "ブロック RAM: $bsrams / $BSRAM_LIMIT"
    if ((bsrams > BSRAM_LIMIT)); then
        die "$id/$cpu のブロック RAM が $BSRAM_LIMIT 個を超えています。メモリを小さくしてください"
    fi
done

echo "synth: OK"
