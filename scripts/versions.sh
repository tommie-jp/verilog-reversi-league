#!/usr/bin/env bash
# OS と道具の版を表示する。lint の結果と LUT の数は道具の版で変わるので、結果と一緒に残しておく。
# 入っていない道具は「なし」と出す。
#
# 使い方: scripts/versions.sh [--check]
#   --check を付けると、表示のあと、CI の版の記録 (docker/ci-versions.txt) と比べる。
#   違う版があれば警告を出す (終了コードは 0 のまま)。CI と scripts/in-ci-env.sh が使う。
#   CI と Docker の両方を同じ記録と比べるので、CI と Docker の版が違えば、どちらかで警告が出る。
set -euo pipefail

readonly USAGE="使い方: scripts/versions.sh [--check]"
# 試験のときだけ、環境変数で別の記録を指せる
readonly EXPECTED_FILE="${CI_VERSIONS_FILE:-$(dirname "${BASH_SOURCE[0]}")/../docker/ci-versions.txt}"

# show <名前> <コマンド> [引数...]: コマンドの出力の 1 行目を表示する
show() {
    local name="$1"
    shift
    local line="なし"
    if command -v "$1" >/dev/null 2>&1; then
        line=$("$@" 2>&1 | head -n 1) || line="版を取れない"
    fi
    printf '%-11s %s\n' "$name:" "$line"
}

# os_field <名前>: /etc/os-release の値を表示する。無ければ何も出さない
os_field() {
    [[ -r /etc/os-release ]] || return 0
    # shellcheck disable=SC1091
    (. /etc/os-release && printf '%s' "${!1:-}")
}

# actual_version <記録の名前>: 今の環境の版を、記録と同じ形で表示する。道具が無ければ何も出さない
actual_version() {
    case "$1" in
    os) printf '%s %s' "$(os_field ID)" "$(os_field VERSION_ID)" ;;
    verilator) command -v verilator >/dev/null 2>&1 && verilator --version | awk '{print $2; exit}' ;;
    yosys) command -v yosys >/dev/null 2>&1 && yosys -V | awk '{print $2; exit}' ;;
    riscv-gcc)
        command -v riscv64-unknown-elf-gcc >/dev/null 2>&1 && riscv64-unknown-elf-gcc -dumpfullversion
        ;;
    *) return 0 ;;
    esac
}

# GitHub Actions の中では、実行の画面の上に出る注釈にする
warn() {
    if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
        echo "::warning title=道具の版が記録と違う::$*"
    else
        echo "警告: $*" >&2
    fi
}

check_versions() {
    if [[ ! -r "$EXPECTED_FILE" ]]; then
        warn "CI の版の記録 ($EXPECTED_FILE) がないので、版を比べられません"
        return 0
    fi
    local key expected actual differ=0
    while IFS='=' read -r key expected; do
        [[ -n "$key" && "$key" != \#* ]] || continue
        actual=$(actual_version "$key") || actual=""
        # 入っていない道具は比べない (対戦のジョブには RISC-V 向けの gcc を入れない、など)
        [[ -n "$actual" ]] || continue
        if [[ "$actual" != "$expected" ]]; then
            warn "$key の版が CI の記録と違います (ここ: $actual、記録: $expected)"
            differ=1
        fi
    done <"$EXPECTED_FILE"
    if ((differ)); then
        warn "lint の結果や LUT の数が、CI と Docker で食い違うことがあります。" \
            "docker/ci-versions.txt と docker/Dockerfile を、CI の今の版に合わせてください"
    else
        echo "道具の版は、CI の版の記録 (docker/ci-versions.txt) と同じ"
    fi
}

check=0
case "${1:-}" in
"") ;;
--check) check=1 ;;
*)
    echo "$USAGE" >&2
    exit 64
    ;;
esac
(($# <= 1)) || {
    echo "$USAGE" >&2
    exit 64
}

os=$(os_field PRETTY_NAME)

echo "== OS と道具の版"
printf '%-11s %s (%s)\n' "OS:" "${os:-わからない}" "$(uname -m)"
show "Verilator" verilator --version
show "Yosys" yosys -V
show "C++" "${CXX:-c++}" --version
show "Python" python3 --version
show "RISC-V gcc" riscv64-unknown-elf-gcc --version

if ((check)); then
    check_versions
fi
