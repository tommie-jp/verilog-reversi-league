#!/usr/bin/env bash
# 新しい CPU を entries/<ID>/<CPU 名>/ に作り、league.toml に足す。
#   - 中身は、見本の CPU (examples/sample/) か、--from で選んだ自分の CPU を写したもの
#   - 対戦に出す CPU が 3 つ未満なら active = true、3 つあれば active = false で足す
#
# 使い方: scripts/new-cpu.sh [--from <写す元の CPU 名>] <新しい CPU 名>
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly MAX_ACTIVE_CPUS=3
usage="使い方: scripts/new-cpu.sh [--from <写す元の CPU 名>] <新しい CPU 名>"

from=""
if [[ "${1:-}" == "--from" ]]; then
    from="${2:-}"
    [[ -n "$from" ]] || die "$usage"
    shift 2
fi
(($# == 1)) || die "$usage"
name="$1"

cd_repo_root
require_cmd python3
id=$(resolve_id)
dir="entries/$id"
config="$dir/league.toml"

[[ "$name" =~ $CPU_NAME_REGEX ]] ||
    die "CPU 名「$name」は使えません。英小文字・数字・- と _ で、32 文字までにしてください"
[[ -f "$config" ]] || die "$config がありません。先に scripts/new-entry.sh を実行してください"
[[ ! -e "$dir/$name" ]] || die "$dir/$name はもうあります"
! grep -qE "^\[cpus\.$name\]" "$config" || die "$config に [cpus.$name] はもうあります"

source_dir="$SAMPLE_DIR"
if [[ -n "$from" ]]; then
    source_dir=$(resolve_cpus "$id" "$from" | sed "s|^|$dir/|")
fi

active_count=$(python3 -m league.entries active "$id" | wc -l) ||
    die "$config を直してください"
active="true"
((active_count < MAX_ACTIVE_CPUS)) || active="false"

cp -r "$source_dir" "$dir/$name"
printf '\n[cpus.%s]\nactive = %s\n' "$name" "$active" >>"$config"

echo "作った: $dir/$name/ ($source_dir を写した)"
echo "足した: $config に [cpus.$name] active = $active"
if [[ "$active" == "false" ]]; then
    echo "対戦に出す CPU がもう $MAX_ACTIVE_CPUS つあるので、active = false で足した。"
    echo "出すときは、$config でほかの 1 つを false にしてから、$name を true にする"
fi
