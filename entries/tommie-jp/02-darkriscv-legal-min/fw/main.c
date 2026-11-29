// DarkRISC-V の上で動く、リバーシの CPU のプログラム。
// 合法手のうち、マスの番号が一番小さい手に打つ。
//
// マスの番号は row * 8 + col (a1 = 0, h1 = 7, a8 = 56, h8 = 63)。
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
#define SQUARES 64
#define DIRECTIONS 8
#define HEAD_LEN 4      // 行の頭から覚えておく文字数
#define MAX_LINE_LEN 127
#define BAD_LINE (-1)   // 改行が CR+LF でない行

enum { EMPTY = 0, MINE = 1, THEIRS = 2 };

static const int8_t DIR_DX[DIRECTIONS] = {1, -1, 0, 0, 1, -1, 1, -1};
static const int8_t DIR_DY[DIRECTIONS] = {0, 0, 1, -1, 1, 1, -1, -1};

static uint8_t board[SQUARES];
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

static void reset_board(int i_am_black) {
    for (int i = 0; i < SQUARES; i++) {
        board[i] = EMPTY;
    }
    // 初期局面: d4・e5 が白、e4・d5 が黒
    uint8_t black = i_am_black ? MINE : THEIRS;
    uint8_t white = i_am_black ? THEIRS : MINE;
    board[27] = white;
    board[36] = white;
    board[28] = black;
    board[35] = black;
}

// index に mover が打ったとき、dir の方向で返る石の数。返らなければ 0
static int run_length(int index, int dir, uint8_t mover) {
    uint8_t other = (uint8_t)(MINE + THEIRS - mover);
    int x = (index & 7) + DIR_DX[dir];
    int y = (index >> 3) + DIR_DY[dir];
    int count = 0;
    while (x >= 0 && x < BOARD_SIZE && y >= 0 && y < BOARD_SIZE) {
        uint8_t stone = board[(y << 3) | x];
        if (stone == mover) {
            return count;
        }
        if (stone != other) {
            return 0;
        }
        count++;
        x += DIR_DX[dir];
        y += DIR_DY[dir];
    }
    return 0;
}

static int is_legal(int index, uint8_t mover) {
    if (board[index] != EMPTY) {
        return 0;
    }
    for (int dir = 0; dir < DIRECTIONS; dir++) {
        if (run_length(index, dir, mover) > 0) {
            return 1;
        }
    }
    return 0;
}

// index に mover の石を置き、挟んだ石を返す
static void play(int index, uint8_t mover) {
    for (int dir = 0; dir < DIRECTIONS; dir++) {
        int count = run_length(index, dir, mover);
        int x = index & 7;
        int y = index >> 3;
        for (int i = 0; i < count; i++) {
            x += DIR_DX[dir];
            y += DIR_DY[dir];
            board[(y << 3) | x] = mover;
        }
    }
    board[index] = mover;
}

// 自分の手を決めて打ち、MOxy か PA を送る
static void think_and_reply(void) {
    for (int index = 0; index < SQUARES; index++) {
        if (is_legal(index, MINE)) {
            play(index, MINE);
            char line[5] = {'M', 'O', (char)('a' + (index & 7)), (char)('1' + (index >> 3)), 0};
            send_line(line);
            return;
        }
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
        play(((head[3] - '1') << 3) | (head[2] - 'a'), THEIRS);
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
