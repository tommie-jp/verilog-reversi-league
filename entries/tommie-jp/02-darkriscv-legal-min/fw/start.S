# リセットのあと最初に動くところ。スタックと変数を用意して main を呼ぶ。
    .section .text.start
    .globl _start
_start:
    la   sp, __stack_top

    # 初期値のある変数を、ROM から RAM に写す
    la   a0, __data_load
    la   a1, __data_start
    la   a2, __data_end
1:  bgeu a1, a2, 2f
    lw   a3, 0(a0)
    sw   a3, 0(a1)
    addi a0, a0, 4
    addi a1, a1, 4
    j    1b

    # 初期値のない変数を 0 にする
2:  la   a1, __bss_start
    la   a2, __bss_end
3:  bgeu a1, a2, 4f
    sw   zero, 0(a1)
    addi a1, a1, 4
    j    3b

4:  call main
5:  j    5b
