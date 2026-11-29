#!/usr/bin/env bash
# ⑪ PR が取り込まれたあと、手元と自分の fork の main を本家の最新に揃える。
#   - 本家の main を fast-forward で取り込み、自分の fork の main にも push する
#     (本家は upstream。無ければ、本家を直接 clone した場合として origin を使う。
#      そのときは本家の main へ push しないように、push を飛ばす)
#   - entry/<ID> の PR が取り込み済みなら、手元のブランチ entry/<ID> を消す
#     (本家が rebase で取り込むとコミットの ID が変わるので、git branch -d では消せない)
#
# 使い方: scripts/sync.sh
# このあと scripts/new-entry.sh を実行すると、最新の main から新しい entry/<ID> を切れる。
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cd_repo_root
require_cmd gh
id=$(resolve_id)
branch="entry/$id"

[[ -z "$(git status --porcelain)" ]] ||
    die "まだコミットしていない変更があります。git status で確かめ、コミットするか片付けてください"

echo "== main を本家の最新に揃える"
git switch main
remote=$(upstream_remote)
git pull --ff-only "$remote" main
# origin が本家のときに push すると、本家の main へ直接 push してしまう (管理者だとルールを迂回できる)
if [[ "$remote" == "origin" ]]; then
    echo "origin が本家なので、main の push は飛ばす"
else
    git push origin main
fi

if git show-ref --verify --quiet "refs/heads/$branch"; then
    if [[ -n "$(find_pr_number "$id" merged)" ]]; then
        git branch -D "$branch"
        echo "取り込み済みなので、手元のブランチ $branch を消した"
    else
        echo "$branch の PR はまだ取り込まれていないので、ブランチは残す"
    fi
fi

echo
echo "次に強くするときは scripts/new-entry.sh で作業ブランチを切る"
