#!/usr/bin/env bash
# OS と道具の版を表示する。lint の結果と LUT の数は道具の版で変わるので、結果と一緒に残しておく。
# 入っていない道具は「なし」と出す。
#
# 使い方: scripts/versions.sh
set -euo pipefail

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

os="わからない"
if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    os=$(. /etc/os-release && echo "${PRETTY_NAME:-${NAME:-わからない}}")
fi

echo "== OS と道具の版"
printf '%-11s %s (%s)\n' "OS:" "$os" "$(uname -m)"
show "Verilator" verilator --version
show "Yosys" yosys -V
show "C++" "${CXX:-c++}" --version
show "Python" python3 --version
show "RISC-V gcc" riscv64-unknown-elf-gcc --version
