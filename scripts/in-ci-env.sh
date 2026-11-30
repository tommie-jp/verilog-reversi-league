#!/usr/bin/env bash
# CI と同じ版の道具が入った Docker のコンテナの中で、コマンドを実行する。
# lint の結果と LUT の数は道具の版で変わるので、PR を出す前に CI と同じ結果を手元で見られる。
#   - 道具は docker/Dockerfile (Ubuntu 26.04 の apt) で入れる。最初の 1 回はイメージを作るので数分かかる
#   - コンテナにはネットワークを渡さない。リポジトリだけを見せ、自分のユーザーの権限で動かす
#   - 作ったプログラムは build-ci-env/ に置く (手元で作った build/ と混ぜない)
#   - 最初に道具の版を表示し、CI の版の記録 (docker/ci-versions.txt) と違えば警告を出す
#
# 使い方: scripts/in-ci-env.sh [コマンド [引数...]]
#   コマンドを省くと scripts/check.sh を実行する。
#   例: scripts/in-ci-env.sh scripts/synth.sh
#       scripts/in-ci-env.sh tests/scripts-test.sh
# scripts/battle.sh は、自分でこのスクリプトを通して動く (コンテナの中かどうかは IN_CI_ENV で見分ける)。
set -euo pipefail
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly IMAGE="verilog-reversi-league-ci"

cd_repo_root
require_cmd docker
# コンテナの中に gh は無いので、ID は外で決めて渡す
id=$(resolve_id)
(($# > 0)) || set -- scripts/check.sh

# 手元の時間帯を、TZ の書き方 (<JST>-09:00 など) にする。コンテナに時間帯のデータが無くても通じる書き方。
# 向きは UTC からの差と逆 (UTC+9 なら -09:00)。コンテナの中の時刻の表示を、手元の時刻に合わせるのに使う
host_timezone() {
    local offset sign
    offset=$(date +%z)
    if [[ "${offset:0:1}" == "+" ]]; then sign="-"; else sign="+"; fi
    printf '<%s>%s%s:%s\n' "$(date +%Z)" "$sign" "${offset:1:2}" "${offset:3:2}"
}

echo "== CI と同じ道具の Docker イメージを用意する ($IMAGE)"
docker build --quiet --tag "$IMAGE" docker/ >/dev/null ||
    die "Docker イメージを作れません。docker が動いているか、ネットワークにつながっているかを確かめてください"

# 環境変数 CONTAINER_NAME があれば、コンテナにその名前を付ける (scripts/battle.sh が、打ち直すときに止めるのに使う)
name_option=()
if [[ -n "${CONTAINER_NAME:-}" ]]; then
    [[ "$CONTAINER_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]] || die "CONTAINER_NAME の形が違います: $CONTAINER_NAME"
    name_option=(--name "$CONTAINER_NAME")
fi

# bash -c の中の "$@" は、コンテナの中で展開する
# shellcheck disable=SC2016
docker run --rm --init --network none "${name_option[@]}" \
    --user "$(id -u):$(id -g)" \
    --env ME="$id" --env HOME=/tmp --env BUILD_DIR="$CI_BUILD_DIR" --env IN_CI_ENV=1 --env TZ="$(host_timezone)" \
    --volume "$PWD:/work" --workdir /work \
    "$IMAGE" bash -c 'scripts/versions.sh --check && echo && exec "$@"' bash "$@"
