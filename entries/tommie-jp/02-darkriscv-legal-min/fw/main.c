// DarkRISC-V の上で動く、リバーシの CPU のプログラム。
// 合法手のうち、マスの番号が一番小さい手に打つ。
//
// マスの番号は row * 8 + col (a1 = 0, h1 = 7, a8 = 56, h8 = 63)。
//
// 盤は、周りを壁で囲んだ 10 x 10 の配列で持つ。隣のマスは配列の添え字に決まった数を足せば
// 求まり、盤の外に出たかは壁に当たったかで分かる (座標の計算と、範囲の判定が要らない)。
//
// RUP の行のうち、次に答える (examples/01-verilog-legal-min と同じ)。
//   SB・SW         対局の始まり (SB なら最初の手を打つ)
//   MOxy・PA       相手の手・パス。自分の手を打つ (打てなければ PA)。対局中でなければ何もしない
//   PI・VE・CA     +PI・+VE02riscv-min・+CA ... を返す
//   EB・EW・ED     対局の終わり。返事はしない
//   BO・空の行     何もしない
//   それ以外       -00 を返す (改行が CR+LF でない行も)
//
// 標準ライブラリは使わない。掛け算・割り算の命令が無い RV32I なので、掛け算と割り算も使わない。
#include <stdint.h>

// UART のレジスタ (src/reversi_top.v のメモリの地図と合わせる)
#define UART_DATA (*(volatile uint32_t *)0x20000000u)
#define UART_STATUS (*(volatile uint32_t *)0x20000004u)
#define UART_RX_READY 1u
#define UART_TX_BUSY 2u

#define BOARD_SIZE 8
#define DIRECTIONS 8
#define STRIDE (BOARD_SIZE + 2)     // 壁を入れた盤の 1 行のマスの数
#define CELLS (STRIDE * STRIDE)
#define FIRST_CELL (STRIDE + 1)     // a1 の添え字
#define LAST_CELL (CELLS - STRIDE - 2)  // h8 の添え字
#define HEAD_LEN 4      // 行の頭から覚えておく文字数
#define MAX_LINE_LEN 127
#define BAD_LINE (-1)   // 改行が CR+LF でない行

enum { EMPTY = 0, MINE = 1, THEIRS = 2, WALL = 3 };

// 8 方向の、隣のマスまでの添え字の差
static const int8_t DIR_STEP[DIRECTIONS] = {1, -1, STRIDE, -STRIDE, STRIDE + 1, STRIDE - 1, -STRIDE + 1, -STRIDE - 1};

static uint8_t board[CELLS];
static int playing;     // 対局中 (SB・SW から EB・EW・ED まで)

static int uart_getc(void) {
    while (!(UART_STATUS & UART_RX_READY)) {
    }
    return (int)(UART_DATA & 0xffu);
}

static void uart_putc(char c) {
    while (UART_STATUS & UART_TX_BUSY) {
    }
    UART_DATA = (uint8_t)c;
}

// 1 行送る。CR+LF は足す
static void send_line(const char *text) {
    while (*text) {
        uart_putc(*text++);
    }
    uart_putc('\r');
    uart_putc('\n');
}

// 1 行受け取る。頭の HEAD_LEN 文字を head に入れ、行の長さを返す。
// 改行は CR+LF だけを認める。LF だけ・CR だけの行なら BAD_LINE を返す
static int read_line(char head[HEAD_LEN]) {
    int len = 0;
    int prev_cr = 0;
    int bad = 0;
    for (;;) {
        int c = uart_getc();
        if (c == '\n') {
            return (bad || !prev_cr) ? BAD_LINE : len;
        }
        if (prev_cr) {
            bad = 1;  // CR のあとに LF 以外が来た
        }
        prev_cr = (c == '\r');
        if (prev_cr) {
            continue;
        }
        if (len < HEAD_LEN) {
            head[len] = (char)c;
        }
        if (len < MAX_LINE_LEN) {
            len++;
        }
    }
}

// マス (col, row) の、board の添え字。掛け算の命令が無いので、10 倍はシフトと足し算でする
static int cell_of(int col, int row) {
    return FIRST_CELL + (row << 3) + (row << 1) + col;
}

static void reset_board(int i_am_black) {
    for (int i = 0; i < CELLS; i++) {
        board[i] = WALL;
    }
    for (int row = 0; row < BOARD_SIZE; row++) {
        for (int col = 0; col < BOARD_SIZE; col++) {
            board[cell_of(col, row)] = EMPTY;
        }
    }
    // 初期局面: d4・e5 が白、e4・d5 が黒
    uint8_t black = i_am_black ? MINE : THEIRS;
    uint8_t white = i_am_black ? THEIRS : MINE;
    board[cell_of(3, 3)] = white;
    board[cell_of(4, 4)] = white;
    board[cell_of(4, 3)] = black;
    board[cell_of(3, 4)] = black;
}

// square に mover が打ったとき、step の方向で返る石の数。返らなければ 0。
// ほとんどの呼び出しは、隣が相手の石でなく、最初の判定で終わる
static int run_length(const uint8_t *square, int step, uint8_t mover, uint8_t other) {
    const uint8_t *p = square + step;
    if (*p != other) {
        return 0;
    }
    int count = 0;
    do {
        count++;
        p += step;
    } while (*p == other);
    return *p == mover ? count : 0;
}

// 空きマス square に mover が打てるか。空きマスであることは、呼ぶ側が確かめる。
// ほとんどの方向は、隣が相手の石でなく、すぐ次の方向に進む。そこを速くするため、8 方向を書き下す:
// 添え字の差が定数になって表 (DIR_STEP) を読まずに済み、よくある側の分岐がまっすぐ進む
#define UNLIKELY(condition) __builtin_expect(!!(condition), 0)
#define FLIPS(step) (UNLIKELY(square[step] == other) && run_length(square, (step), mover, other) > 0)
static int is_legal(const uint8_t *square, uint8_t mover, uint8_t other) {
    return FLIPS(1) || FLIPS(-1) || FLIPS(STRIDE) || FLIPS(-STRIDE) ||
           FLIPS(STRIDE + 1) || FLIPS(STRIDE - 1) || FLIPS(-STRIDE + 1) || FLIPS(-STRIDE - 1);
}
#undef FLIPS

// square に mover の石を置き、挟んだ石を返す
static void play(uint8_t *square, uint8_t mover) {
    uint8_t other = (uint8_t)(MINE + THEIRS - mover);
    for (int dir = 0; dir < DIRECTIONS; dir++) {
        int step = DIR_STEP[dir];
        // 隣が相手の石の方向だけ、その先をたどる (関数を呼ぶ回数を減らす)
        if (square[step] != other) {
            continue;
        }
        uint8_t *p = square;
        for (int count = run_length(square, step, mover, other); count > 0; count--) {
            p += step;
            *p = mover;
        }
    }
    *square = mover;
}

// 自分の手を決めて打ち、MOxy か PA を送る。マスの番号の小さい順 (a1, b1, ..., h8) に調べる
static void think_and_reply(void) {
    for (uint8_t *square = &board[FIRST_CELL]; square <= &board[LAST_CELL]; square++) {
        // 石のあるマスと、行の間の壁は、ここで飛ばす
        if (*square != EMPTY || !is_legal(square, MINE, THEIRS)) {
            continue;
        }
        play(square, MINE);
        // 添え字から列と行に戻す。割り算の命令が無いので、1 行分ずつ引く (打つ手が決まった 1 回だけ)
        int col = (int)(square - &board[FIRST_CELL]);
        int row = 0;
        while (col >= STRIDE) {
            col -= STRIDE;
            row++;
        }
        char line[5] = {'M', 'O', (char)('a' + col), (char)('1' + row), 0};
        send_line(line);
        return;
    }
    send_line("PA");
}

static int is_command(const char *head, int len, char c0, char c1) {
    return len == 2 && head[0] == c0 && head[1] == c1;
}

static void handle_line(const char *head, int len) {
    int is_mo = len == 4 && head[0] == 'M' && head[1] == 'O' && head[2] >= 'a' && head[2] <= 'h' &&
                head[3] >= '1' && head[3] <= '8';
    int is_pa = is_command(head, len, 'P', 'A');
    int is_end = len == 2 && head[0] == 'E' && (head[1] == 'B' || head[1] == 'W' || head[1] == 'D');

    if (len == BAD_LINE) {
        send_line("-00");
    } else if (is_command(head, len, 'S', 'B')) {
        playing = 1;
        reset_board(1);
        think_and_reply();
    } else if (is_command(head, len, 'S', 'W')) {
        playing = 1;
        reset_board(0);
    } else if ((is_mo || is_pa) && !playing) {
        // 対局中でないときの MO・PA は黙って捨てる
    } else if (is_mo) {
        play(&board[cell_of(head[2] - 'a', head[3] - '1')], THEIRS);
        think_and_reply();
    } else if (is_pa) {
        think_and_reply();
    } else if (is_command(head, len, 'P', 'I')) {
        send_line("+PI");
    } else if (is_command(head, len, 'V', 'E')) {
        send_line("+VE02riscv-min");
    } else if (is_command(head, len, 'C', 'A')) {
        // BO は受け取っても何もしないので、一覧には入れない
        send_line("+CA PI VE CA SB SW MO PA EB EW ED");
    } else if (is_end) {
        playing = 0;
    } else if (len == 0 || (len >= 2 && head[0] == 'B' && head[1] == 'O')) {
        // 何もしない
    } else {
        send_line("-00");
    }
}

int main(void) {
    char head[HEAD_LEN] = {0, 0, 0, 0};
    for (;;) {
        int len = read_line(head);
        handle_line(head, len);
    }
}
