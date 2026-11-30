#!/usr/bin/env bash
# 考える時間を、どこで使ったかを調べる (gcc のプロファイルにあたるもの)。
# CPU をプロファイル用に作り直し、参考の相手と黒と白で 1 局ずつ打たせる。その間、考える時間の
# 1 クロックごとに CPU の中の信号を 1 つ読み、値ごとのクロック数を多い順に表示する。
#
# 使い方: scripts/profile.sh [-o 相手] [-s 信号] [-e ELF] [-n 行数] <CPU 名>
#   -o  相手 (ref/random・ref/greedy など)。省くと ref/greedy
#   -s  読む信号。reversi_top から書く (例: reversi_top.state)。32 ビットまで。
#       省くと、src/darkriscv.v のある CPU ではプログラムカウンタ (reversi_top.u_core.PC)
#   -e  信号がプログラムカウンタのとき、関数と行に直すのに使う ELF (gcc に -g を付けて作ったもの)。
#       省くと、fw/build/firmware.elf があればそれを使う。無ければ値のまま表示する
#   -n  行ごと・値ごとの表に出す行数。省くと 15
# 記録は build/profile/<ID>/<CPU 名>/samples.txt に残る。
#
# プロファイル用のプログラムは、中の信号を読めるようにするぶん遅い。対戦には使わない。
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

readonly USAGE="使い方: scripts/profile.sh [-o 相手] [-s 信号] [-e ELF] [-n 行数] <CPU 名>"
readonly DARKRISCV_PC="reversi_top.u_core.PC"
readonly SIGNAL_REGEX='^reversi_top(\.[A-Za-z_][A-Za-z0-9_$]*)+$'

opponent="ref/greedy"
signal=""
elf=""
top=15
while getopts "o:s:e:n:" opt; do
    case "$opt" in
    o) opponent="$OPTARG" ;;
    s) signal="$OPTARG" ;;
    e) elf="$OPTARG" ;;
    n) top="$OPTARG" ;;
    *) die "$USAGE" ;;
    esac
done
shift $((OPTIND - 1))
(($# == 1)) || die "$USAGE"
[[ "$top" =~ ^[1-9][0-9]*$ ]] || die "-n には正の整数を渡してください: $top"
[[ -z "$elf" || -f "$elf" ]] || die "$elf がありません"
[[ -z "$elf" ]] || elf=$(realpath "$elf")

cd_repo_root
require_cmd verilator
require_cmd python3
id=$(resolve_id)
mapfile -t cpus < <(resolve_cpus "$id" "$1")
cpu="${cpus[0]}"
entry="entries/$id/$cpu"

if [[ -z "$signal" ]]; then
    [[ -f "$entry/src/darkriscv.v" ]] ||
        die "-s で読む信号を選んでください (例: -s reversi_top.state)"
    signal="$DARKRISCV_PC"
    if [[ -z "$elf" && -f "$entry/fw/build/firmware.elf" ]]; then
        elf="$entry/fw/build/firmware.elf"
    fi
fi
[[ "$signal" =~ $SIGNAL_REGEX ]] || die "信号は reversi_top.名前 の形で書いてください: $signal"

# 置き場所を対戦用 (build/<ID>/<CPU 名>) と分ける。同じ場所だと、テストベンチの作り直しが起きない
profile_build="$BUILD_DIR/profile"
out="$profile_build/$id/$cpu"
mkdir -p "$out"
mapfile -t sources < <(list_sources "$id" "$cpu")
echo "== $id/$cpu: プロファイル用に Verilator でプログラムにする"
if ! verilator --cc --exe --build -j 0 -O2 -Wno-fatal --quiet \
    --vpi --public-flat-rw -CFLAGS -DRUP_PROFILE \
    --top-module "$TOP_MODULE" -Mdir "$out" -o Vreversi_top \
    harness/harness.cpp "${sources[@]}" >"$out/build.log" 2>&1; then
    cat "$out/build.log" >&2
    die "$id/$cpu をプログラムにできません。上の表示を見てください"
fi

samples="$out/samples.txt"
rm -f "$samples"
echo "== 対局 (相手は $opponent、読む信号は $signal)"
RUP_PROFILE_SIGNAL="$signal" RUP_PROFILE_OUT="$(realpath "$out")/samples.txt" \
    python3 -m league.run --challenger "$id/$cpu" --opponent "$opponent" \
    --build "$profile_build" --output "$out/match.json"
[[ -s "$samples" ]] || die "記録がありません。信号の名前 ($signal) を確かめてください"

echo
if [[ -n "$elf" ]]; then
    python3 -m league.prof "$samples" --elf "$elf" --top "$top"
else
    python3 -m league.prof "$samples" --top "$top"
fi
