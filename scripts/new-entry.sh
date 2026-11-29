#!/usr/bin/env bash
# ② 作業ブランチ entry/<ID> と、投稿の置き場所 entries/<ID>/ を作る。
#   - 見本の CPU (examples/01-verilog-legal-min/) を entries/<ID>/01-verilog-legal-min/ に写す
#   - 設定ファイル entries/<ID>/league.toml を作り、01-verilog-legal-min を対戦に出す
# すでにあるファイルは上書きしない。
#
# 使い方: scripts/new-entry.sh
#   ID は環境変数 ME か、gh でログイン中の ID を使う。
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cd_repo_root
id=$(resolve_id)
branch="entry/$id"
dir="entries/$id"

if [[ "$(git branch --show-current)" == "$branch" ]]; then
    echo "ブランチ $branch にいます"
elif git show-ref --verify --quiet "refs/heads/$branch"; then
    git switch "$branch"
else
    git switch -c "$branch"
fi

mkdir -p "$dir"

if [[ ! -e "$dir/01-verilog-legal-min" ]]; then
    cp -r "$SAMPLE_DIR" "$dir/01-verilog-legal-min"
    echo "作った: $dir/01-verilog-legal-min/ (見本の CPU を写した)"
fi

if [[ ! -e "$dir/league.toml" ]]; then
    cat >"$dir/league.toml" <<'EOF'
# 対戦に出す CPU を選ぶ。CPU は entries/<ID>/<CPU 名>/ に置く。
# active = true の CPU だけが対戦する。true にできるのは 3 つまで。
# 4 つ目を出したいときは、どれか 1 つを active = false にする (ディレクトリは消さなくてよい)。

[cpus.01-verilog-legal-min]
active = true
EOF
    echo "作った: $dir/league.toml"
fi

echo
echo "次は scripts/check.sh で、見本の CPU のまま手順を確かめる"
