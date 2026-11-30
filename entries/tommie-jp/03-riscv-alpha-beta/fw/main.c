// DarkRISC-V の上で動く、リバーシの CPU のプログラム。
// αβ 法 (アルファベータ法) で先を読み、一番よい手を打つ。
//
// - 先読みは反復深化: 1 手先、2 手先、... と深くしていき、考える時間が 10 秒 (2.7 億クロック) に
//   達したら止める。打つのは、最後に読み切った深さで一番よかった手
// - 手を打つ前に、読み切った深さを RUP の STATUS の行 (ST d=<深さ>) で知らせる
// - 空きマスの数まで読めたら、終局まで読み切ったことになる。そこで止める
// - 局面の評価は、マスの重み (隅が高く、隅の隣が低い) の合計。終局なら石の数の差
// - 手を調べる順は、マスの重みの大きい順 (αβ 法の枝刈りがよく効く)。
//   1 つ前の深さで一番よかった手は、最初に調べる
//
// マスの番号は row * 8 + col (a1 = 0, h1 = 7, a8 = 56, h8 = 63)。
// 盤は、周りを壁で囲んだ 10 x 10 の配列で持つ。隣のマスは配列の添え字に決まった数を足せば
// 求まり、盤の外に出たかは壁に当たったかで分かる。
//
// RUP の行のうち、次に答える (examples/01-verilog-legal-min と同じ)。
//   SB・SW         対局の始まり (SB なら最初の手を打つ)
//   MOxy・PA       相手の手・パス。自分の手を打つ (打てなければ PA)。対局中でなければ何もしない
//   PI・VE・CA     +PI・+VE02riscv-ab・+CA ... を返す
//   EB・EW・ED     対局の終わり。返事はしない
//   BO<64 文字>    対局中でなければ局面を覚え、次の SB・SW でその局面から始める (1 局だけ)。返事はしない
//   空の行         何もしない
//   それ以外       -00 を返す (改行が CR+LF でない行も)
//
// 標準ライブラリは使わない。掛け算・割り算の命令が無い RV32I なので、掛け算と割り算も使わない。
#include <stdint.h>

// UART とクロックのレジスタ (src/reversi_top.v のメモリの地図と合わせる)
#define UART_DATA (*(volatile uint32_t *)0x20000000u)
#define UART_STATUS (*(volatile uint32_t *)0x20000004u)
#define CLOCK_COUNT (*(volatile uint32_t *)0x20000008u)  // リセットからのクロック数 (32 ビットで一周する)
#define UART_RX_READY 1u
#define UART_TX_BUSY 2u

#define CLOCK_HZ 27000000u
#define THINK_SECONDS 10u
// 考える時間の上限 (2.7 億クロック。制限時間の 1 分より短い)。試すときは make CFLAGS_EXTRA=-DTHINK_CLOCKS=... で短くできる
#ifndef THINK_CLOCKS
#define THINK_CLOCKS (THINK_SECONDS * CLOCK_HZ)
#endif

#define BOARD_SIZE 8
#define SQUARES 60          // 初めから石のある真ん中の 4 マスを除いたマスの数
#define DIRECTIONS 8
#define STRIDE (BOARD_SIZE + 2)     // 壁を入れた盤の 1 行のマスの数
#define CELLS (STRIDE * STRIDE)
#define FIRST_CELL (STRIDE + 1)     // a1 の添え字
#define LAST_CELL (CELLS - STRIDE - 2)  // h8 の添え字
#define HEAD_LEN 4      // 行の頭から覚えておく文字数
#define BOARD_CELLS (BOARD_SIZE * BOARD_SIZE)   // BO の行の盤の文字数
#define BOARD_LINE_LEN (2 + BOARD_CELLS)        // BO の行の長さ
#define MAX_LINE_LEN 127
#define BAD_LINE (-1)   // 改行が CR+LF でない行
#define NO_MOVE (-1)

#define INFINITY_SCORE (1 << 20)
#define DISC_SCORE_SHIFT 10  // 終局の石の差 1 個を、マスの重みの合計 (最大 600 ほど) より重くする
#define UNDO_SIZE 1024       // 打った手で返した石を覚えておく所 (読みの道筋の分だけ使う)

enum { EMPTY = 0, MINE = 1, THEIRS = 2, WALL = 3 };

// 8 方向の、隣のマスまでの添え字の差
static const int8_t DIR_STEP[DIRECTIONS] = {1, -1, STRIDE, -STRIDE, STRIDE + 1, STRIDE - 1, -STRIDE + 1, -STRIDE - 1};

// マスの重み (board の添え字ごと。壁は 0)
static const int8_t WEIGHT[CELLS] = {
       0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
       0,  100,  -20,   10,    5,    5,   10,  -20,  100,    0,
       0,  -20,  -50,   -2,   -2,   -2,   -2,  -50,  -20,    0,
       0,   10,   -2,   -1,   -1,   -1,   -1,   -2,   10,    0,
       0,    5,   -2,   -1,   -1,   -1,   -1,   -2,    5,    0,
       0,    5,   -2,   -1,   -1,   -1,   -1,   -2,    5,    0,
       0,   10,   -2,   -1,   -1,   -1,   -1,   -2,   10,    0,
       0,  -20,  -50,   -2,   -2,   -2,   -2,  -50,  -20,    0,
       0,  100,  -20,   10,    5,    5,   10,  -20,  100,    0,
       0,    0,    0,    0,    0,    0,    0,    0,    0,    0,
};

// 手を調べる順。重みの大きい順で、同じ重みならマスの番号の小さい順 (board の添え字)
static const uint8_t ORDER[SQUARES] = {
    11, 18, 81, 88, 13, 16, 31, 38, 61, 68, 83, 86, 14, 15, 41, 48, 51, 58, 84, 85,
    33, 34, 35, 36, 43, 46, 53, 56, 63, 64, 65, 66, 23, 24, 25, 26, 32, 37, 42, 47,
    52, 57, 62, 67, 73, 74, 75, 76, 12, 17, 21, 28, 71, 78, 82, 87, 22, 27, 72, 77,
};

static uint8_t board[CELLS];
static int empties;     // 空きマスの数
static int playing;     // 対局中 (SB・SW から EB・EW・ED まで)

// BO の行の盤 (a1, b1, ... h8 の順。'0' 空き・'1' 黒・'2' 白)。start_valid なら、次の対局はこの局面から始める
static char start_squares[BOARD_CELLS];
static int start_valid;

static uint8_t undo_cells[UNDO_SIZE];  // 返した石の添え字を積む
static int undo_top;

static uint32_t think_start;  // 考え始めたときの CLOCK_COUNT
static int out_of_time;       // 考える時間を使い切った。読みかけの深さの結果は捨てる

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

// 1 行受け取る。頭の HEAD_LEN 文字を head に入れ、行の長さを返す。BO の行なら、盤の文字を start_squares に入れる。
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
        } else if (len < BOARD_LINE_LEN && head[0] == 'B' && head[1] == 'O') {
            start_squares[len - 2] = (char)c;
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

// BO の行の盤を確かめる。文字が '0'・'1'・'2' だけで、石が 4 個以上あれば 1
static int board_line_is_valid(const char *head, int len) {
    if (len != BOARD_LINE_LEN) {
        return 0;
    }
    // 盤の頭の 2 文字は head に入っている
    start_squares[0] = head[2];
    start_squares[1] = head[3];
    int count = 0;
    for (int i = 0; i < BOARD_CELLS; i++) {
        char c = start_squares[i];
        if (c < '0' || c > '2') {
            return 0;
        }
        if (c == '0') {
            count++;
        }
    }
    return count <= SQUARES;
}

// 対局の盤を用意する。BO で局面を渡されていればその局面、いなければ初期局面。渡された局面は 1 局だけに使う
static void reset_board(int i_am_black) {
    uint8_t black = i_am_black ? MINE : THEIRS;
    uint8_t white = i_am_black ? THEIRS : MINE;
    for (int i = 0; i < CELLS; i++) {
        board[i] = WALL;
    }
    empties = 0;
    const char *square = start_squares;
    for (int row = 0; row < BOARD_SIZE; row++) {
        for (int col = 0; col < BOARD_SIZE; col++) {
            char c = start_valid ? *square++ : '0';
            board[cell_of(col, row)] = (c == '1') ? black : (c == '2') ? white : EMPTY;
            if (c == '0') {
                empties++;
            }
        }
    }
    if (!start_valid) {
        // 初期局面: d4・e5 が白、e4・d5 が黒
        board[cell_of(3, 3)] = white;
        board[cell_of(4, 4)] = white;
        board[cell_of(4, 3)] = black;
        board[cell_of(3, 4)] = black;
        empties = SQUARES;
    }
    start_valid = 0;
}

// square に mover が打ったとき、step の方向で返る石の数。返らなければ 0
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
// ほとんどの方向は、隣が相手の石でなく、すぐ次の方向に進む。そこを速くするため、8 方向を書き下す
#define UNLIKELY(condition) __builtin_expect(!!(condition), 0)
#define FLIPS(step) (UNLIKELY(square[step] == other) && run_length(square, (step), mover, other) > 0)
static int is_legal(const uint8_t *square, uint8_t mover, uint8_t other) {
    return FLIPS(1) || FLIPS(-1) || FLIPS(STRIDE) || FLIPS(-STRIDE) ||
           FLIPS(STRIDE + 1) || FLIPS(STRIDE - 1) || FLIPS(-STRIDE + 1) || FLIPS(-STRIDE - 1);
}
#undef FLIPS

static int has_move(uint8_t mover, uint8_t other) {
    for (int i = 0; i < SQUARES; i++) {
        const uint8_t *square = &board[ORDER[i]];
        if (*square == EMPTY && is_legal(square, mover, other)) {
            return 1;
        }
    }
    return 0;
}

// cell に mover の石を置き、挟んだ石を返す。返した石は undo_cells に積み、その数を返す
static int make_move(int cell, uint8_t mover, uint8_t other) {
    uint8_t *square = &board[cell];
    int flipped = 0;
    for (int dir = 0; dir < DIRECTIONS; dir++) {
        int step = DIR_STEP[dir];
        if (square[step] != other) {
            continue;
        }
        uint8_t *p = square;
        for (int count = run_length(square, step, mover, other); count > 0; count--) {
            p += step;
            *p = mover;
            undo_cells[undo_top++] = (uint8_t)(p - board);
            flipped++;
        }
    }
    *square = mover;
    empties--;
    return flipped;
}

// make_move を取り消す。返した石を other に戻し、cell を空きマスにする
static void undo_move(int cell, int flipped, uint8_t other) {
    while (flipped-- > 0) {
        board[undo_cells[--undo_top]] = other;
    }
    board[cell] = EMPTY;
    empties++;
}

// 相手の手を盤に置く。取り消さないので、積んだものは捨てる
static void play_theirs(int cell) {
    make_move(cell, THEIRS, MINE);
    undo_top = 0;
}

// mover から見た、局面の評価 (マスの重みの合計)
static int evaluate(uint8_t mover, uint8_t other) {
    int mine = 0;
    int theirs = 0;
    for (int i = FIRST_CELL; i <= LAST_CELL; i++) {
        if (board[i] == mover) {
            mine += WEIGHT[i];
        } else if (board[i] == other) {
            theirs += WEIGHT[i];
        }
    }
    return mine - theirs;
}

// mover から見た、終局の評価 (石の数の差)
static int final_score(uint8_t mover, uint8_t other) {
    int mine = 0;
    int theirs = 0;
    for (int i = FIRST_CELL; i <= LAST_CELL; i++) {
        if (board[i] == mover) {
            mine++;
        } else if (board[i] == other) {
            theirs++;
        }
    }
    return (mine - theirs) << DISC_SCORE_SHIFT;
}

static int time_is_up(void) {
    if (!out_of_time && CLOCK_COUNT - think_start >= THINK_CLOCKS) {
        out_of_time = 1;
    }
    return out_of_time;
}

// αβ 法 (negamax の形)。mover が打つ局面を depth 手先まで読み、mover から見た評価を返す。
// 時間を使い切ったら 0 を返す (呼ぶ側は out_of_time を見て、結果を捨てる)
static int alpha_beta(int depth, int alpha, int beta, uint8_t mover, uint8_t other, int passed) {
    if (time_is_up()) {
        return 0;
    }
    if (empties == 0) {
        return final_score(mover, other);
    }
    if (depth == 0) {
        return evaluate(mover, other);
    }
    int best = -INFINITY_SCORE;
    int moved = 0;
    for (int i = 0; i < SQUARES && alpha < beta; i++) {
        int cell = ORDER[i];
        if (board[cell] != EMPTY || !is_legal(&board[cell], mover, other)) {
            continue;
        }
        moved = 1;
        int flipped = make_move(cell, mover, other);
        int score = -alpha_beta(depth - 1, -beta, -alpha, other, mover, 0);
        undo_move(cell, flipped, other);
        if (out_of_time) {
            return 0;
        }
        if (score > best) {
            best = score;
            if (score > alpha) {
                alpha = score;
            }
        }
    }
    if (moved) {
        return best;
    }
    if (passed) {
        return final_score(mover, other);  // 両方とも打てない: 終局
    }
    // パス。手数は進めないので、深さはそのまま。
    // 末尾で呼んで符号を変えると、gcc が符号を掛け算 (RV32I には無い) で持ち越すループにするので、
    // いったん受け取って out_of_time を見てから返す
    int score = alpha_beta(depth, -beta, -alpha, other, mover, 1);
    return out_of_time ? 0 : -score;
}

// 自分の手番の局面を depth 手先まで読み、一番よい手の添え字を返す。first の手を最初に調べる
static int search_root(int depth, int first) {
    int best_cell = NO_MOVE;
    int alpha = -INFINITY_SCORE;
    for (int i = -1; i < SQUARES; i++) {
        int cell = i < 0 ? first : ORDER[i];
        if (cell == NO_MOVE || (i >= 0 && cell == first)) {
            continue;
        }
        if (board[cell] != EMPTY || !is_legal(&board[cell], MINE, THEIRS)) {
            continue;
        }
        int flipped = make_move(cell, MINE, THEIRS);
        int score = -alpha_beta(depth - 1, -INFINITY_SCORE, -alpha, THEIRS, MINE, 0);
        undo_move(cell, flipped, THEIRS);
        if (out_of_time) {
            return NO_MOVE;
        }
        if (score > alpha) {
            alpha = score;
            best_cell = cell;
        }
    }
    return best_cell;
}

// 0〜99 を 10 進の文字にして text に書き、書いた文字の数を返す (割り算を使わない)
static int write_number(char *text, int value) {
    int tens = 0;
    while (value >= 10) {
        value -= 10;
        tens++;
    }
    int len = 0;
    if (tens > 0) {
        text[len++] = (char)('0' + tens);
    }
    text[len++] = (char)('0' + value);
    return len;
}

// 自分の手を決めて打ち、ST d=<深さ> と MOxy (打てなければ PA) を送る
static void think_and_reply(void) {
    if (!has_move(MINE, THEIRS)) {
        send_line("PA");
        return;
    }
    think_start = CLOCK_COUNT;
    out_of_time = 0;
    int best_cell = NO_MOVE;
    int depth_done = 0;
    for (int depth = 1; depth <= empties; depth++) {
        int cell = search_root(depth, best_cell);
        if (out_of_time) {
            break;
        }
        best_cell = cell;
        depth_done = depth;
    }
    if (best_cell == NO_MOVE) {
        // 1 手先も読み切れなかった (起こらないはず)。打てる手のうち、調べる順で最初の手に打つ
        for (int i = 0; i < SQUARES && best_cell == NO_MOVE; i++) {
            if (board[ORDER[i]] == EMPTY && is_legal(&board[ORDER[i]], MINE, THEIRS)) {
                best_cell = ORDER[i];
            }
        }
    }
    make_move(best_cell, MINE, THEIRS);
    undo_top = 0;

    char status[8] = {'S', 'T', ' ', 'd', '=', 0, 0, 0};
    write_number(&status[5], depth_done);
    send_line(status);

    // 添え字から列と行に戻す。割り算の命令が無いので、1 行分ずつ引く
    int col = best_cell - FIRST_CELL;
    int row = 0;
    while (col >= STRIDE) {
        col -= STRIDE;
        row++;
    }
    char line[5] = {'M', 'O', (char)('a' + col), (char)('1' + row), 0};
    send_line(line);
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
        play_theirs(cell_of(head[2] - 'a', head[3] - '1'));
        think_and_reply();
    } else if (is_pa) {
        think_and_reply();
    } else if (is_command(head, len, 'P', 'I')) {
        send_line("+PI");
    } else if (is_command(head, len, 'V', 'E')) {
        send_line("+VE02riscv-ab");
    } else if (is_command(head, len, 'C', 'A')) {
        send_line("+CA PI VE CA SB SW MO PA BO EB EW ED");
    } else if (is_end) {
        playing = 0;
    } else if (len >= 2 && head[0] == 'B' && head[1] == 'O') {
        // 局面を受け取るのは、対局中でないときだけ。形の違う BO は捨てる
        if (!playing) {
            start_valid = board_line_is_valid(head, len);
        }
    } else if (len == 0) {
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
