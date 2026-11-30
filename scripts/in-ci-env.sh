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
readonly CI_BUILD_DIR="build-ci-env"

cd_repo_root
require_cmd docker
# コンテナの中に gh は無いので、ID は外で決めて渡す
id=$(resolve_id)
(($# > 0)) || set -- scripts/check.sh

echo "== CI と同じ道具の Docker イメージを用意する ($IMAGE)"
docker build --quiet --tag "$IMAGE" docker/ >/dev/null ||
    die "Docker イメージを作れません。docker が動いているか、ネットワークにつながっているかを確かめてください"

# bash -c の中の "$@" は、コンテナの中で展開する
# shellcheck disable=SC2016
docker run --rm --init --network none \
    --user "$(id -u):$(id -g)" \
    --env ME="$id" --env HOME=/tmp --env BUILD_DIR="$CI_BUILD_DIR" --env IN_CI_ENV=1 \
    --volume "$PWD:/work" --workdir /work \
    "$IMAGE" bash -c 'scripts/versions.sh --check && echo && exec "$@"' bash "$@"
