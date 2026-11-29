#!/usr/bin/env bash
# 新しい CPU を entries/<ID>/<CPU 名>/ に作り、league.toml に足す。
#   - 中身は、見本の CPU (examples/01-verilog-legal-min/) か、--from で選んだ自分の CPU か、
#     --example で選んだ見本 (examples/ の下のディレクトリの名前) を写したもの
#   - 対戦に出す CPU が 3 つ未満なら active = true、3 つあれば active = false で足す
#
# 使い方: scripts/new-cpu.sh [--from <写す元の CPU 名> | --example <見本の名前>] <新しい CPU 名>
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly MAX_ACTIVE_CPUS=3
usage="使い方: scripts/new-cpu.sh [--from <写す元の CPU 名> | --example <見本の名前>] <新しい CPU 名>"

from=""
example=""
case "${1:-}" in
--from)
    from="${2:-}"
    [[ -n "$from" ]] || die "$usage"
    shift 2
    ;;
--example)
    example="${2:-}"
    [[ -n "$example" ]] || die "$usage"
    shift 2
    ;;
esac
(($# == 1)) || die "$usage"
name="$1"

cd_repo_root
require_cmd python3
id=$(resolve_id)
dir="entries/$id"
config="$dir/league.toml"

[[ "$name" =~ $CPU_NAME_REGEX ]] ||
    die "CPU 名「$name」は使えません。英数字・- と _ で、32 文字までにしてください"
[[ -f "$config" ]] || die "$config がありません。先に scripts/new-entry.sh を実行してください"
[[ ! -e "$dir/$name" ]] || die "$dir/$name はもうあります"
! grep -qE "^\[cpus\.$name\]" "$config" || die "$config に [cpus.$name] はもうあります"

source_dir="$SAMPLE_DIR"
if [[ -n "$from" ]]; then
    source_dir=$(resolve_cpus "$id" "$from" | sed "s|^|$dir/|")
elif [[ -n "$example" ]]; then
    # 見本の名前はディレクトリ名に使うので、CPU 名と同じ形だけを通す (../ などを通さない)
    [[ "$example" =~ $CPU_NAME_REGEX && -d "$EXAMPLES_DIR/$example/src" ]] ||
        die "見本「$example」がありません。$EXAMPLES_DIR/ の下のディレクトリの名前を書いてください"
    source_dir="$EXAMPLES_DIR/$example"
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
