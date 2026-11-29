#!/usr/bin/env bash
# ⑨ ⑩ 自分の PR の CI が終わるまで待ち、結果を見る。
#   - CI が失敗したら、失敗したところのログを表示する
#   - CI が通ったら、結果を書く CI (publish) が PR にコメントし終わるまで待つ
#   - 最後に PR のコメント (対局の結果) を表示する
#
# 使い方: scripts/pr-status.sh
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# 結果を書く CI を待つ回数と間隔 (秒)
readonly PUBLISH_WAIT_TRIES=30
readonly PUBLISH_WAIT_INTERVAL=10

require_cmd gh
id=$(resolve_id)
branch="entry/$id"

pr=$(find_pr_number "$id" all)
[[ -n "$pr" ]] || die "$branch からの PR が見つかりません。先に scripts/submit.sh を実行してください"
echo "== PR #$pr: https://github.com/$UPSTREAM_REPO/pull/$pr"

echo "== CI (終わるまで待つ)"
if gh pr checks "$pr" --repo "$UPSTREAM_REPO" --watch; then
    echo "CI: OK"
    # 結果のコメントは、対戦の CI (battle) が終わってから、別の CI (publish) が書く。
    # publish の実行は main の commit で記録されるので、battle が終わった時刻より後の
    # github-actions[bot] のコメントを待つ
    head_sha=$(gh pr view "$pr" --repo "$UPSTREAM_REPO" --json headRefOid --jq .headRefOid)
    battle_done=$(gh run list --repo "$UPSTREAM_REPO" --workflow battle.yml --limit 20 \
        --json headSha,updatedAt --jq "[.[] | select(.headSha == \"$head_sha\")][0].updatedAt // empty")
    if [[ -n "$battle_done" ]]; then
        echo "== 結果のコメントを待つ"
        found=0
        for ((try = 0; try < PUBLISH_WAIT_TRIES; try++)); do
            found=$(gh api "repos/$UPSTREAM_REPO/issues/$pr/comments" --jq "[.[] |
                select(.user.login == \"github-actions[bot]\" and .created_at >= \"$battle_done\")] | length")
            ((found > 0)) && break
            sleep "$PUBLISH_WAIT_INTERVAL"
        done
        ((found > 0)) || echo "結果のコメントがまだ付かない。少し待ってから、もう一度実行する"
    fi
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
# gh pr view --comments は、古い gh (2.45 など) では GitHub の仕様の変更で失敗するので、API で読む
gh api "repos/$UPSTREAM_REPO/issues/$pr/comments" \
    --jq '.[] | "--- \(.user.login) (\(.created_at))\n\(.body)\n"'
