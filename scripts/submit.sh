#!/usr/bin/env bash
# ⑦ 投稿をコミットして自分の fork に push し、本家に PR を出す。
#   1. scripts/check.sh で、対戦に出す CPU を全部確かめる
#   2. entries/<ID>/ だけをコミットする
#   3. 本家の main と比べて、entries/<ID>/ の外を変えていないかを確かめる
#      本家は upstream。無ければ、本家を直接 clone した場合として origin を使う
#   4. 自分の fork (origin) に push する
#   5. PR がまだ無ければ出す。あれば push だけで CI がもう一度動く
#
# 使い方: scripts/submit.sh [-m コミットのメッセージ]
#   -m を省くと「feat: <ID> の CPU を投稿する」になる。
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

message=""
while getopts "m:" opt; do
    case "$opt" in
    m) message="$OPTARG" ;;
    *) die "使い方: scripts/submit.sh [-m コミットのメッセージ]" ;;
    esac
done
shift $((OPTIND - 1))

cd_repo_root
require_cmd gh
id=$(resolve_id)
branch="entry/$id"
dir="entries/$id"
message="${message:-feat: $id の CPU を投稿する}"

[[ "$(git branch --show-current)" == "$branch" ]] ||
    die "ブランチ $branch で実行してください (scripts/new-entry.sh で作る)"

"$here/check.sh"

echo "== コミット"
git add -- "$dir"
if git diff --cached --quiet -- "$dir"; then
    echo "新しい変更はないので、コミットしない"
else
    # 前に別のファイルを git add していても、entries/<ID>/ の外はコミットに入れない
    git commit -m "$message" -- "$dir"
fi

echo "== $dir の外を変えていないか"
remote=$(upstream_remote)
git fetch --quiet "$remote" main ||
    die "本家 ($remote) の main を取れません。git remote -v で確かめてください"
outside=$(git diff --name-only "$remote/main...HEAD" | grep -v "^$dir/" || true)
if [[ -n "$outside" ]]; then
    echo "$outside" >&2
    die "上のファイルは $dir の外です。投稿では変えられません"
fi

echo "== 自分の fork に push"
git push -u origin "$branch"

pr=$(find_pr_number "$id" open)
if [[ -n "$pr" ]]; then
    echo "PR #$pr はもう出ています。push したので CI がもう一度動く"
else
    gh pr create --repo "$UPSTREAM_REPO" --base main --head "$id:$branch" \
        --title "feat: $id の CPU を投稿する" \
        --body "$dir/ に CPU を置きました。"
fi

echo
echo "次は scripts/pr-status.sh で CI の結果を見る"
