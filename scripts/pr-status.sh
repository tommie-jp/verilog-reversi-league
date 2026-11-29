#!/usr/bin/env bash
# ⑨ ⑩ 自分の PR の CI が終わるまで待ち、結果を見る。
#   - CI が失敗したら、失敗したところのログを表示する
#   - 最後に PR のコメント (対局の結果) を表示する
#
# 使い方: scripts/pr-status.sh
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd gh
id=$(resolve_id)
branch="entry/$id"

pr=$(find_pr_number "$id" all)
[[ -n "$pr" ]] || die "$branch からの PR が見つかりません。先に scripts/submit.sh を実行してください"
echo "== PR #$pr: https://github.com/$UPSTREAM_REPO/pull/$pr"

echo "== CI (終わるまで待つ)"
if gh pr checks "$pr" --repo "$UPSTREAM_REPO" --watch; then
    echo "CI: OK"
else
    echo
    echo "CI が通っていないか、まだ動いていない。初めての投稿なら、管理者の承認を待つ (⑧)"
    run=$(gh run list --repo "$UPSTREAM_REPO" --branch "$branch" --user "$id" --limit 1 \
        --json databaseId,conclusion --jq '.[] | select(.conclusion == "failure") | .databaseId')
    if [[ -n "$run" ]]; then
        echo "== 失敗したところのログ"
        gh run view "$run" --repo "$UPSTREAM_REPO" --log-failed
    fi
fi

echo
echo "== PR のコメント"
gh pr view "$pr" --repo "$UPSTREAM_REPO" --comments
