#!/usr/bin/env bash
# PR を出す前に、対戦に出す CPU をまとめて確かめる。
#   設定 league.toml (active = true が 3 つまで、など)
#   ④ scripts/lint.sh
#   ⑤ scripts/match.sh (参考の相手と打ち、違反がないか)
#   ⑥ scripts/synth.sh
#
# 使い方: scripts/check.sh [CPU 名...]
#   CPU 名を省くと、league.toml で active = true の CPU を全部確かめる。
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/lib.sh
source "$here/lib.sh"

cd_repo_root
require_cmd python3
id=$(resolve_id)

"$here/versions.sh"
echo
echo "== 設定: entries/$id/league.toml"
python3 -m league.entries check "$id" || die "entries/$id/league.toml を直してください"
echo

"$here/lint.sh" "$@"
echo
"$here/match.sh" "$@"
echo
"$here/synth.sh" "$@"
echo
echo "check: すべて OK"
