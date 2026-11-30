# fw/main.c をコンパイルして、../src/rom.v を作り直す。
#
# 使い方: make        (rom.v を作る)
#         make clean  (途中のファイルを消す)
# 要るもの: riscv64-unknown-elf-gcc (Ubuntu なら apt の gcc-riscv64-unknown-elf)・python3

CROSS   ?= riscv64-unknown-elf-
CC      := $(CROSS)gcc
OBJCOPY := $(CROSS)objcopy
OBJDUMP := $(CROSS)objdump

# -O2: 速さを優先する。-Os より 2 割ほど考える時間が短い (プログラムは 4 KB の ROM に十分収まる)
# -g: scripts/profile.sh が関数と行に直すのに使う。rom.v は変わらない
# -fno-tree-loop-distribute-patterns: ループを memset の呼び出しに置き換えさせない (標準ライブラリが無いため)
CFLAGS  := -march=rv32i -mabi=ilp32 -O2 -g -ffreestanding -nostdlib -Wall -Wextra -Werror \
           -fno-tree-loop-distribute-patterns
LDFLAGS := -T link.ld -Wl,--gc-sections -Wl,--no-warn-rwx-segments

BUILD := build
ROM   := ../src/rom.v

all: $(ROM)

$(BUILD)/firmware.elf: start.S main.c link.ld Makefile
	mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ start.S main.c
	$(OBJDUMP) -d $@ > $(BUILD)/firmware.lst

$(BUILD)/firmware.bin: $(BUILD)/firmware.elf
	$(OBJCOPY) -O binary $< $@

$(ROM): $(BUILD)/firmware.bin mkrom.py
	python3 mkrom.py $< $@ "$$($(CC) --version | head -n 1)"

clean:
	rm -rf $(BUILD)

.PHONY: all clean
