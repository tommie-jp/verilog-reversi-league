// αβ 法 (アルファベータ法) で先を読み、一番よい手を打つ CPU。
// examples/01-verilog-legal-min を元に、手の選び方を先読みに変えた。読み方は 03-riscv-alpha-beta と同じ。
//
// - 先読みは反復深化: 1 手先、2 手先、... と深くしていき、考える時間が 10 秒 (2.7 億クロック) に
//   達したら止める。打つのは、最後に読み切った深さで一番よかった手
// - 手を打つ前に、読み切った深さを RUP の STATUS の行 (ST d=<深さ>) で知らせる
// - 空きマスの数まで読めたら、終局まで読み切ったことになる。そこで止める
// - 局面の評価は、マスの重みの合計。終局なら石の数の差 (square_weights.v)
// - 手を調べる順は、マスの重みの大きい順。1 つ前の深さで一番よかった手は、最初に調べる
//
// マスの番号は row * 8 + col (a1 = 0, h1 = 7, a8 = 56, h8 = 63)。
// 盤は「自分の石」と「相手の石」の 2 つの 64 ビット (ビットボード) で持つ。
// 合法手と返る石は、8 方向を同時に調べて 1 クロックで求める (ray_fill.v)。
// 先読みは negamax の形で、局面は常に「これから打つ側 = me」として持つ。
// 再帰の代わりに、親の局面と調べかけの状態をスタック (frame_stack.v、ブロック RAM) に積む。
//
// RUP の行のうち、次に答える。
//   SB・SW         対局の始まり (SB なら最初の手を打つ)
//   MOxy・PA       相手の手・パス。自分の手を打つ (打てなければ PA)。対局中でなければ何もしない
//   PI・VE・CA     +PI・+VE02verilog-ab・+CA ... を返す
//   EB・EW・ED     対局の終わり。返事はしない
//   BO<64 文字>    対局中でなければ局面を覚え、次の SB・SW でその局面から始める (1 局だけ)。返事はしない
//   空の行         何もしない
//   それ以外       -00 を返す (改行が CR+LF でない行も)
`default_nettype none

module reversi_top #(
    // 考える時間の上限 (クロック数)。27 MHz で 10 秒。制限時間の 1 分より短い
    parameter integer THINK_CLOCKS = 270_000_000,
    // 読む深さの上限。試すときに小さくすると、決まった深さで読む
    parameter integer MAX_DEPTH = 60
) (
    input  wire clk,      // 27 MHz
    input  wire rst_n,
    input  wire uart_rx,
    output wire uart_tx
);
    localparam integer CLKS_PER_BIT = 234;  // 27 MHz / 115200 bps

    // 初期局面: d4・e5 が白、e4・d5 が黒
    localparam [63:0] INIT_BLACK = (64'd1 << 28) | (64'd1 << 35);
    localparam [63:0] INIT_WHITE = (64'd1 << 27) | (64'd1 << 36);
    localparam [5:0]  INIT_EMPTIES = 6'd60;

    localparam [31:0] THINK_LIMIT = THINK_CLOCKS;
    localparam [5:0]  DEPTH_LIMIT = MAX_DEPTH[5:0];

    // 評価の値。終局の石の差 (64 << 10) より大きい数を「無限大」にする
    localparam integer SW = 22;
    localparam signed [SW-1:0] INF     = 22'sd1048576;  // 1 << 20
    localparam signed [SW-1:0] NEG_INF = -22'sd1048576;

    // スタックの 1 段 (フレーム)。下位から
    //   [0] pass_wait (この段はパスして子を読んでいる)  [1] passed  [2] moved
    //   [8:3] empties  [14:9] depth  best・beta・alpha (SW ビットずつ)  moves・op・me (64 ビットずつ)
    localparam integer F_EMPTIES = 3;
    localparam integer F_DEPTH   = 9;
    localparam integer F_BEST    = 15;
    localparam integer F_BETA    = F_BEST + SW;
    localparam integer F_ALPHA   = F_BETA + SW;
    localparam integer F_MOVES   = F_ALPHA + SW;
    localparam integer F_OP      = F_MOVES + 64;
    localparam integer F_ME      = F_OP + 64;
    localparam integer FW        = F_ME + 64;
    // 段の数。読む深さは空きマスの数 (60) までで、パスの段は続けて積まれないので、121 段あれば足りる
    localparam integer STACK_AW  = 7;

    // 送る行の本文 (CR+LF は後で足す)
    localparam integer VE_LEN = 15;
    localparam [8*VE_LEN-1:0] VE_TEXT = "+VE02verilog-ab";
    localparam integer CA_LEN = 36;
    localparam [8*CA_LEN-1:0] CA_TEXT = "+CA PI VE CA SB SW MO PA BO EB EW ED";

    // BO の行: "BO" と、盤の 64 文字 (a1, b1, ... h8 の順。'0' 空き・'1' 黒・'2' 白)
    localparam [6:0] BO_LEN = 7'd66;

    localparam [2:0] MSG_MO  = 3'd0;
    localparam [2:0] MSG_PA  = 3'd1;
    localparam [2:0] MSG_PI  = 3'd2;
    localparam [2:0] MSG_VE  = 3'd3;
    localparam [2:0] MSG_CA  = 3'd4;
    localparam [2:0] MSG_ERR = 3'd5;
    localparam [2:0] MSG_ST  = 3'd6;  // ST d=<深さ>。送り終えたら MO を送る

    // 状態
    localparam [4:0] S_IDLE       = 5'd0;
    localparam [4:0] S_SEND       = 5'd1;
    localparam [4:0] S_OPP_GO     = 5'd2;   // 相手の手で返る石を求める
    localparam [4:0] S_OPP_FLIP   = 5'd3;
    localparam [4:0] S_THINK      = 5'd4;   // 考え始める
    localparam [4:0] S_THINK_GO   = 5'd5;   // 自分の合法手を求める
    localparam [4:0] S_THINK_GEN  = 5'd6;
    localparam [4:0] S_THINK_PICK = 5'd7;   // 打てなければ PA。打てるなら読み始める
    localparam [4:0] S_ITER_START = 5'd8;   // 反復深化の 1 回 (深さ depth_iter) を始める
    localparam [4:0] S_ENTER      = 5'd9;   // 局面に入る。葉でなければ合法手を求め始める
    localparam [4:0] S_GEN        = 5'd10;  // 合法手を待つ
    localparam [4:0] S_NEXT       = 5'd11;  // 次の手を選ぶか、この局面の値を返す
    localparam [4:0] S_FLIP       = 5'd12;  // 選んだ手で返る石を待ち、子の局面に入る
    localparam [4:0] S_LEAF       = 5'd13;  // 葉の局面を評価する
    localparam [4:0] S_RET        = 5'd14;  // 値 val を親に返す
    localparam [4:0] S_RET_WAIT   = 5'd15;  // パスの段から続けて返すとき、スタックの読み出しを待つ
    localparam [4:0] S_ITER_DONE  = 5'd16;  // 反復深化の 1 回を読み切った
    localparam [4:0] S_MY_MOVE    = 5'd17;  // 決めた手を打つ
    localparam [4:0] S_MY_GO      = 5'd18;
    localparam [4:0] S_MY_FLIP    = 5'd19;

    // 一番小さい番号の 1 のビットの番号 (1 つだけ立っている値に使う)
    function [5:0] bit_index(input [63:0] b);
        integer i;
        begin
            bit_index = 6'd0;
            for (i = 0; i < 64; i = i + 1) begin
                if (b[i]) bit_index = bit_index | i[5:0];
            end
        end
    endfunction

    // ---------------------------------------------------------------
    // UART
    // ---------------------------------------------------------------
    wire [7:0] rx_data;
    wire       rx_valid;
    reg        tx_start;
    reg  [7:0] tx_data;
    wire       tx_busy;

    uart_rx #(.CLKS_PER_BIT(CLKS_PER_BIT)) u_rx (
        .clk(clk), .rst_n(rst_n), .rx(uart_rx), .data(rx_data), .valid(rx_valid)
    );
    uart_tx #(.CLKS_PER_BIT(CLKS_PER_BIT)) u_tx (
        .clk(clk), .rst_n(rst_n), .start(tx_start), .data(tx_data), .tx(uart_tx), .busy(tx_busy)
    );

    // ---------------------------------------------------------------
    // 行の受け取り (examples/01-verilog-legal-min が元)。行の頭の 4 文字と長さを覚える。
    // 改行は CR+LF だけを認める。LF だけ・CR だけの行は、違反の行 (lbad) として渡す。
    // BO の行は、盤の文字を届いた順に bo_black・bo_white に送り込む (64 文字そろうと、a1 がビット 0 に来る)
    // ---------------------------------------------------------------
    reg  [7:0] ch0, ch1, ch2, ch3;   // 受け取り中の行
    reg  [6:0] len;
    reg  [7:0] l0, l1, l2, l3;       // 受け取り終わった行
    reg  [6:0] llen;
    reg        line_ready;
    wire       line_taken;
    reg        prev_cr;              // 直前の文字が CR
    reg        bad;                  // 受け取り中の行に、LF の続かない CR があった
    reg        lbad;                 // 受け取り終わった行は、改行が CR+LF でなかった
    reg [63:0] bo_black, bo_white;   // BO の行の盤。次の BO の行が来るまで変わらない
    reg  [6:0] bo_empties;           // 受け取り中の BO の行の、空きマスの数
    reg        bo_bad;               // 受け取り中の BO の行に、盤の文字でないものがあった
    reg        lbo_ok;               // 受け取り終わった行は、形の正しい BO だった
    reg  [5:0] lbo_empties;          // その BO の盤の、空きマスの数

    wire       rx_in_bo  = (ch0 == "B") && (ch1 == "O") && (len >= 7'd2);
    wire       rx_square = (rx_data == "0") || (rx_data == "1") || (rx_data == "2");

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            {ch0, ch1, ch2, ch3} <= 32'd0;
            {l0, l1, l2, l3}     <= 32'd0;
            len        <= 7'd0;
            llen       <= 7'd0;
            line_ready <= 1'b0;
            prev_cr    <= 1'b0;
            bad        <= 1'b0;
            lbad       <= 1'b0;
            bo_black    <= 64'd0;
            bo_white    <= 64'd0;
            bo_empties  <= 7'd0;
            bo_bad      <= 1'b0;
            lbo_ok      <= 1'b0;
            lbo_empties <= 6'd0;
        end else begin
            if (line_taken) line_ready <= 1'b0;
            if (rx_valid) begin
                prev_cr <= (rx_data == 8'h0D);
                if (rx_data == 8'h0A) begin  // LF で 1 行
                    {l0, l1, l2, l3} <= {ch0, ch1, ch2, ch3};
                    llen       <= len;
                    line_ready <= 1'b1;
                    len        <= 7'd0;
                    lbad       <= bad || !prev_cr;  // 直前が CR でなければ違反
                    bad        <= 1'b0;
                    // 石が 4 個より少ない盤 (空きマスが 60 より多い) は、局面として受け取らない
                    lbo_ok      <= rx_in_bo && (len == BO_LEN) && !bo_bad && (bo_empties <= {1'b0, INIT_EMPTIES});
                    lbo_empties <= bo_empties[5:0];
                    bo_empties  <= 7'd0;
                    bo_bad      <= 1'b0;
                end else begin
                    if (prev_cr) bad <= 1'b1;  // CR のあとに LF 以外が来た
                    if (rx_data != 8'h0D) begin
                        if (rx_in_bo) begin
                            if (len < BO_LEN && rx_square) begin
                                bo_black <= {rx_data == "1", bo_black[63:1]};
                                bo_white <= {rx_data == "2", bo_white[63:1]};
                                if (rx_data == "0") bo_empties <= bo_empties + 7'd1;
                            end else begin
                                bo_bad <= 1'b1;
                            end
                        end
                        case (len)
                            7'd0:    ch0 <= rx_data;
                            7'd1:    ch1 <= rx_data;
                            7'd2:    ch2 <= rx_data;
                            7'd3:    ch3 <= rx_data;
                            default: ;
                        endcase
                        if (len != 7'd127) len <= len + 1'b1;
                    end
                end
            end
        end
    end

    // 受け取った行の中身
    wire is_len2   = (llen == 7'd2);
    wire is_sb     = is_len2 && l0 == "S" && l1 == "B";
    wire is_sw     = is_len2 && l0 == "S" && l1 == "W";
    wire is_pa     = is_len2 && l0 == "P" && l1 == "A";
    wire is_pi     = is_len2 && l0 == "P" && l1 == "I";
    wire is_ve     = is_len2 && l0 == "V" && l1 == "E";
    wire is_ca     = is_len2 && l0 == "C" && l1 == "A";
    wire is_end    = is_len2 && l0 == "E" && (l1 == "B" || l1 == "W" || l1 == "D");
    wire is_bo     = l0 == "B" && l1 == "O";
    wire is_mo     = llen == 7'd4 && l0 == "M" && l1 == "O"
                     && l2 >= "a" && l2 <= "h" && l3 >= "1" && l3 <= "8";
    // 'a' = 8'h61・'1' = 8'h31 なので、下位 3 ビットから 1 を引くと 0〜7 になる
    wire [5:0] mo_index = {l3[2:0] - 3'd1, l2[2:0] - 3'd1};

    // ---------------------------------------------------------------
    // 盤と先読みのレジスタ
    // ---------------------------------------------------------------
    reg  [4:0]  state;
    reg         playing;          // 対局中 (SB・SW から EB・EW・ED まで)
    reg  [63:0] gme, gop;         // 対局の盤 (自分の石・相手の石)
    reg  [5:0]  gempties;         // 対局の盤の空きマスの数
    reg         start_valid;      // BO で局面を渡された。次の対局は bo_black・bo_white から始める
    reg  [5:0]  start_empties;    // その局面の空きマスの数

    // 読んでいる局面 (これから打つ側が me)。ray_fill と square_weights はこの 2 つを見る
    reg  [63:0] me, op;
    reg  [63:0] mv;               // 打つ手 (1 ビット)
    reg  [63:0] moves;            // まだ調べていない合法手
    reg  signed [SW-1:0] alpha, beta, best;
    reg  signed [SW-1:0] val;     // 親に返す値 (この局面を打つ側から見た値)
    reg  [5:0]  depth;            // あと何手読むか
    reg  [5:0]  empties;
    reg         moved;            // この局面で 1 手以上調べた
    reg         passed;           // 1 つ前の手がパスだった
    reg         leaf_final;       // S_LEAF で、終局の評価 (石の差) を使う
    reg  [STACK_AW-1:0] sp;       // スタックに積んだ段の数 (0 なら今の局面が根)

    reg  [5:0]  depth_iter;       // 反復深化で今読んでいる深さ
    reg  [5:0]  depth_done;       // 読み切った深さ (0 = まだ読み切っていない)
    reg  [5:0]  best_index;       // 読み切った深さで一番よかった手
    reg  [5:0]  root_try;         // 根で今調べている手
    reg  [5:0]  root_best;        // 根で今の深さのうち一番よい手
    reg  [31:0] elapsed;          // 考え始めてからのクロック数

    reg  [2:0]  msg;
    reg  [5:0]  msg_pos;

    // ---------------------------------------------------------------
    // 部品: 8 方向の探索・マスの重み・スタック
    // ---------------------------------------------------------------
    wire        at_root  = (sp == {STACK_AW{1'b0}});
    wire        time_up  = (elapsed >= THINK_LIMIT);
    wire        is_leaf  = (empties == 6'd0) || (depth == 6'd0);
    wire        no_more  = (alpha >= beta) || (moves == 64'd0);  // この局面で調べる手が尽きた

    wire signed [SW-1:0] heuristic, disc_score;
    wire [63:0] ordered_pick;
    square_weights #(.SW(SW)) u_weights (
        .clk(clk), .me(me), .op(op), .moves(moves),
        .heuristic(heuristic), .disc_score(disc_score), .pick(ordered_pick)
    );

    // 次に調べる手。根では、1 つ前の深さで一番よかった手を最初に調べる
    wire [63:0] prev_best = 64'd1 << best_index;
    wire [63:0] pick      = (at_root && |(moves & prev_best)) ? prev_best : ordered_pick;
    wire [5:0]  pick_index = bit_index((state == S_THINK_PICK) ? ordered_pick : pick);

    wire        ray_start = (state == S_OPP_GO) || (state == S_THINK_GO) || (state == S_MY_GO)
                         || (state == S_ENTER && !time_up && !is_leaf)
                         || (state == S_NEXT && !no_more);
    wire [63:0] ray_seed  = (state == S_NEXT) ? pick
                          : (state == S_THINK_GO || state == S_ENTER) ? me : mv;
    wire        ray_done;
    wire [63:0] ray_moves, ray_flips;
    ray_fill u_ray (
        .clk(clk), .rst_n(rst_n), .start(ray_start), .mover(me), .other(op), .seed(ray_seed),
        .done(ray_done), .moves(ray_moves), .flips(ray_flips)
    );

    // 子の局面に入るとき、今の段を積む。パスで入るときは pass_wait を立てる
    wire           push_move = (state == S_FLIP) && ray_done;
    wire           push_pass = (state == S_NEXT) && no_more && !moved && !passed;
    wire [FW-1:0]  frame_out = {me, op, moves, alpha, beta, best, depth, empties, moved, passed, push_pass};
    wire [FW-1:0]  frame_in;
    frame_stack #(.W(FW), .AW(STACK_AW)) u_stack (
        .clk(clk), .we(push_move || push_pass), .waddr(sp), .wdata(frame_out),
        .raddr(sp - 1'b1), .rdata(frame_in)
    );

    wire [63:0]          f_me      = frame_in[F_ME +: 64];
    wire [63:0]          f_op      = frame_in[F_OP +: 64];
    wire [63:0]          f_moves   = frame_in[F_MOVES +: 64];
    wire signed [SW-1:0] f_alpha   = $signed(frame_in[F_ALPHA +: SW]);
    wire signed [SW-1:0] f_beta    = $signed(frame_in[F_BETA +: SW]);
    wire signed [SW-1:0] f_best    = $signed(frame_in[F_BEST +: SW]);
    wire [5:0]           f_depth   = frame_in[F_DEPTH +: 6];
    wire [5:0]           f_empties = frame_in[F_EMPTIES +: 6];
    wire                 f_moved   = frame_in[2];
    wire                 f_passed  = frame_in[1];
    wire                 f_pass_wait = frame_in[0];
    wire signed [SW-1:0] score     = -val;  // 子の値を、親の側から見た値にする

    assign line_taken = (state == S_IDLE) && line_ready;

    // 次の対局の開始局面
    wire [63:0] start_black = start_valid ? bo_black : INIT_BLACK;
    wire [63:0] start_white = start_valid ? bo_white : INIT_WHITE;

    // ---------------------------------------------------------------
    // 送る行
    // ---------------------------------------------------------------
    // 深さの 10 の位と 1 の位 (深さは 60 まで。割り算は使わない)
    wire [2:0] depth_tens = (depth_done >= 6'd60) ? 3'd6 : (depth_done >= 6'd50) ? 3'd5
                          : (depth_done >= 6'd40) ? 3'd4 : (depth_done >= 6'd30) ? 3'd3
                          : (depth_done >= 6'd20) ? 3'd2 : (depth_done >= 6'd10) ? 3'd1 : 3'd0;
    wire [5:0] depth_ones = depth_done - ({3'd0, depth_tens} << 3) - ({3'd0, depth_tens} << 1);

    function [7:0] digit(input [5:0] value);
        digit = "0" + {2'd0, value};
    endfunction

    // 送る行の長さ (CR+LF を除く)
    reg [5:0] cur_len;
    always @(*) begin
        case (msg)
            MSG_MO:  cur_len = 6'd4;
            MSG_PA:  cur_len = 6'd2;
            MSG_VE:  cur_len = VE_LEN[5:0];
            MSG_CA:  cur_len = CA_LEN[5:0];
            MSG_ST:  cur_len = (depth_tens != 3'd0) ? 6'd7 : 6'd6;
            default: cur_len = 6'd3;  // +PI・-00
        endcase
    end

    // 本文の msg_pos 文字目
    reg [7:0] body_byte;
    always @(*) begin
        case (msg)
            MSG_MO: case (msg_pos)
                6'd0:    body_byte = "M";
                6'd1:    body_byte = "O";
                6'd2:    body_byte = "a" + {5'd0, best_index[2:0]};
                default: body_byte = "1" + {5'd0, best_index[5:3]};
            endcase
            MSG_ST: case (msg_pos)
                6'd0:    body_byte = "S";
                6'd1:    body_byte = "T";
                6'd2:    body_byte = " ";
                6'd3:    body_byte = "d";
                6'd4:    body_byte = "=";
                6'd5:    body_byte = (depth_tens != 3'd0) ? digit({3'd0, depth_tens}) : digit(depth_ones);
                default: body_byte = digit(depth_ones);
            endcase
            MSG_PA:  body_byte = (msg_pos == 6'd0) ? "P" : "A";
            MSG_PI:  body_byte = (msg_pos == 6'd0) ? "+" : (msg_pos == 6'd1) ? "P" : "I";
            MSG_VE:  body_byte = VE_TEXT[8 * (VE_LEN - 1 - {26'd0, msg_pos}) +: 8];
            MSG_CA:  body_byte = CA_TEXT[8 * (CA_LEN - 1 - {26'd0, msg_pos}) +: 8];
            default: body_byte = (msg_pos == 6'd0) ? "-" : "0";
        endcase
    end

    wire [7:0] cur_byte = (msg_pos < cur_len) ? body_byte
                        : (msg_pos == cur_len) ? 8'h0D : 8'h0A;

    // ---------------------------------------------------------------
    // 考える時間
    // ---------------------------------------------------------------
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n)                 elapsed <= 32'd0;
        else if (state == S_THINK)  elapsed <= 32'd0;
        else if (!time_up)          elapsed <= elapsed + 32'd1;
    end

    // ---------------------------------------------------------------
    // 行の処理と先読み
    // ---------------------------------------------------------------
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            state      <= S_IDLE;
            playing    <= 1'b0;
            gme        <= 64'd0;
            gop        <= 64'd0;
            gempties   <= INIT_EMPTIES;
            start_valid   <= 1'b0;
            start_empties <= INIT_EMPTIES;
            me         <= 64'd0;
            op         <= 64'd0;
            mv         <= 64'd0;
            moves      <= 64'd0;
            alpha      <= NEG_INF;
            beta       <= INF;
            best       <= NEG_INF;
            val        <= {SW{1'b0}};
            depth      <= 6'd0;
            empties    <= 6'd0;
            moved      <= 1'b0;
            passed     <= 1'b0;
            leaf_final <= 1'b0;
            sp         <= {STACK_AW{1'b0}};
            depth_iter <= 6'd0;
            depth_done <= 6'd0;
            best_index <= 6'd0;
            root_try   <= 6'd0;
            root_best  <= 6'd0;
            msg        <= MSG_ERR;
            msg_pos    <= 6'd0;
            tx_start   <= 1'b0;
            tx_data    <= 8'd0;
        end else begin
            tx_start <= 1'b0;
            case (state)
                S_IDLE: begin
                    if (line_ready) begin
                        msg_pos <= 6'd0;
                        if (lbad) begin
                            msg   <= MSG_ERR;
                            state <= S_SEND;
                        end else if (is_sb || is_sw) begin
                            // BO で渡された局面があれば、そこから始める。渡された局面は 1 局だけに使う
                            playing     <= 1'b1;
                            gme         <= is_sb ? start_black : start_white;
                            gop         <= is_sb ? start_white : start_black;
                            gempties    <= start_valid ? start_empties : INIT_EMPTIES;
                            start_valid <= 1'b0;
                            if (is_sb) state <= S_THINK;
                        end else if ((is_mo || is_pa) && !playing) begin
                            state <= S_IDLE;  // 対局中でないときの MO・PA は黙って捨てる
                        end else if (is_mo) begin
                            // 相手の手: 相手を打つ側にして、返る石を求める
                            me    <= gop;
                            op    <= gme;
                            mv    <= 64'd1 << mo_index;
                            state <= S_OPP_GO;
                        end else if (is_pa) begin
                            state <= S_THINK;
                        end else if (is_pi) begin
                            msg   <= MSG_PI;
                            state <= S_SEND;
                        end else if (is_ve) begin
                            msg   <= MSG_VE;
                            state <= S_SEND;
                        end else if (is_ca) begin
                            msg   <= MSG_CA;
                            state <= S_SEND;
                        end else if (is_end || is_bo || llen == 7'd0) begin
                            if (is_end) playing <= 1'b0;
                            // 局面を受け取るのは、対局中でないときだけ。形の違う BO は捨てる
                            if (is_bo && !playing) begin
                                start_valid   <= lbo_ok;
                                start_empties <= lbo_empties;
                            end
                            state <= S_IDLE;
                        end else begin
                            msg   <= MSG_ERR;
                            state <= S_SEND;
                        end
                    end
                end

                S_OPP_GO: state <= S_OPP_FLIP;

                S_OPP_FLIP: begin
                    if (ray_done) begin
                        gop      <= gop | mv | ray_flips;
                        gme      <= gme & ~ray_flips;
                        gempties <= gempties - 6'd1;
                        state    <= S_THINK;
                    end
                end

                S_THINK: begin  // elapsed はここで 0 に戻る
                    me    <= gme;
                    op    <= gop;
                    state <= S_THINK_GO;
                end

                S_THINK_GO: state <= S_THINK_GEN;

                S_THINK_GEN: begin
                    if (ray_done) begin
                        moves <= ray_moves;
                        state <= S_THINK_PICK;
                    end
                end

                S_THINK_PICK: begin
                    if (moves == 64'd0) begin
                        msg   <= MSG_PA;
                        state <= S_SEND;
                    end else begin
                        // 1 手先も読み切れなかったときのために、調べる順で最初の手を覚えておく
                        best_index <= pick_index;
                        depth_done <= 6'd0;
                        depth_iter <= 6'd1;
                        state      <= S_ITER_START;
                    end
                end

                S_ITER_START: begin
                    me      <= gme;
                    op      <= gop;
                    depth   <= depth_iter;
                    empties <= gempties;
                    alpha   <= NEG_INF;
                    beta    <= INF;
                    passed  <= 1'b0;
                    sp      <= {STACK_AW{1'b0}};
                    state   <= S_ENTER;
                end

                S_ENTER: begin
                    if (time_up) begin
                        state <= S_MY_MOVE;  // 読みかけの深さの結果は捨てる
                    end else if (is_leaf) begin
                        leaf_final <= (empties == 6'd0);
                        state      <= S_LEAF;
                    end else begin
                        state <= S_GEN;  // 合法手を求め始めた (ray_start)
                    end
                end

                S_GEN: begin
                    if (ray_done) begin
                        moves <= ray_moves;
                        best  <= NEG_INF;
                        moved <= 1'b0;
                        state <= S_NEXT;
                    end
                end

                S_NEXT: begin
                    if (!no_more) begin
                        // 次の手を調べる。返る石を求め始めた (ray_start)
                        mv    <= pick;
                        moves <= moves & ~pick;
                        moved <= 1'b1;
                        if (at_root) root_try <= pick_index;
                        state <= S_FLIP;
                    end else if (moved) begin
                        val   <= best;
                        state <= S_RET;
                    end else if (passed) begin
                        leaf_final <= 1'b1;  // 両方とも打てない: 終局
                        state      <= S_LEAF;
                    end else begin
                        // パス。手数は進めないので、深さはそのまま (push_pass で今の段を積む)
                        me     <= op;
                        op     <= me;
                        alpha  <= -beta;
                        beta   <= -alpha;
                        passed <= 1'b1;
                        sp     <= sp + 1'b1;
                        state  <= S_ENTER;
                    end
                end

                S_FLIP: begin
                    if (ray_done) begin
                        // 子の局面に入る (push_move で今の段を積む)
                        me      <= op & ~ray_flips;
                        op      <= me | mv | ray_flips;
                        alpha   <= -beta;
                        beta    <= -alpha;
                        depth   <= depth - 6'd1;
                        empties <= empties - 6'd1;
                        passed  <= 1'b0;
                        sp      <= sp + 1'b1;
                        state   <= S_ENTER;
                    end
                end

                S_LEAF: begin  // square_weights は S_ENTER (または S_NEXT) の局面を数え終えている
                    val   <= leaf_final ? disc_score : heuristic;
                    state <= S_RET;
                end

                S_RET: begin
                    if (at_root) begin
                        state <= S_ITER_DONE;
                    end else begin
                        // 親の段を戻す
                        me      <= f_me;
                        op      <= f_op;
                        moves   <= f_moves;
                        beta    <= f_beta;
                        depth   <= f_depth;
                        empties <= f_empties;
                        moved   <= f_moved;
                        passed  <= f_passed;
                        sp      <= sp - 1'b1;
                        if (f_pass_wait) begin
                            // パスした段の値は、子の値の符号を変えたもの。そのまま親に返す
                            alpha <= f_alpha;
                            best  <= f_best;
                            val   <= score;
                            state <= S_RET_WAIT;
                        end else begin
                            best  <= (score > f_best) ? score : f_best;
                            alpha <= (score > f_alpha) ? score : f_alpha;
                            if (sp == {{(STACK_AW - 1){1'b0}}, 1'b1} && score > f_alpha) root_best <= root_try;
                            state <= S_NEXT;
                        end
                    end
                end

                S_RET_WAIT: state <= S_RET;

                S_ITER_DONE: begin
                    best_index <= root_best;
                    depth_done <= depth_iter;
                    if (depth_iter >= gempties || depth_iter >= DEPTH_LIMIT) begin
                        state <= S_MY_MOVE;
                    end else begin
                        depth_iter <= depth_iter + 6'd1;
                        state      <= S_ITER_START;
                    end
                end

                S_MY_MOVE: begin
                    me    <= gme;
                    op    <= gop;
                    mv    <= prev_best;
                    state <= S_MY_GO;
                end

                S_MY_GO: state <= S_MY_FLIP;

                S_MY_FLIP: begin
                    if (ray_done) begin
                        gme      <= gme | mv | ray_flips;
                        gop      <= gop & ~ray_flips;
                        gempties <= gempties - 6'd1;
                        msg      <= (depth_done != 6'd0) ? MSG_ST : MSG_MO;
                        msg_pos  <= 6'd0;
                        state    <= S_SEND;
                    end
                end

                default: begin  // S_SEND: 1 文字ずつ送り、最後に CR+LF。ST のあとは MO を続ける
                    if (!tx_busy && !tx_start) begin
                        tx_data  <= cur_byte;
                        tx_start <= 1'b1;
                        msg_pos  <= msg_pos + 1'b1;
                        if (msg_pos == cur_len + 6'd1) begin
                            if (msg == MSG_ST) begin
                                msg     <= MSG_MO;
                                msg_pos <= 6'd0;
                            end else begin
                                state <= S_IDLE;
                            end
                        end
                    end
                end
            endcase
        end
    end

endmodule

`default_nettype wire
