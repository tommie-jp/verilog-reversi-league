# CI (GitHub Actions の ubuntu-26.04) と同じ版の道具を、同じ apt から入れた環境。
# scripts/in-ci-env.sh が使う。CI のランナーの版 (.github/workflows/ の runs-on) を変えたら、
# ここと、版の記録 (docker/ci-versions.txt) も合わせる。
FROM ubuntu:26.04

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        gcc-riscv64-unknown-elf \
        git \
        python3 \
        verilator \
        yosys \
    && apt-get clean

WORKDIR /work
