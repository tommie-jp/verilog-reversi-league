// 見本の CPU「欲張り」。合法手のうち、返る石が一番多い手に打つ。同じ数なら、マスの番号が小さい手。
// 参考の相手 ref/greedy (league/opponents/greedy_player.py) と同じ手を選ぶ。
//
// マスの番号は row * 8 + col (a1 = 0, h1 = 7, a8 = 56, h8 = 63)。
// 盤は「自分の石」と「相手の石」の 2 つの 64 ビット (ビットボード) で持つ。
// 合法手の探索と石を返す処理は、8 方向を 1 方向ずつ順に調べる。1 方向は 7 クロック。
//
// 手の決め方 (examples/01-verilog-legal-min との違いはここだけ):
//   1. 合法手を全部探す (56 クロック)
//   2. 合法手を番号の小さい順に 1 つずつ試し、返る石を数える (1 手につき 56 クロック)。
//      今までの一番より多いときだけ、その手を覚える (同じ数なら、先に試した番号の小さい手が残る)
//   3. 覚えた手を打つ
// 合法手が 30 個あっても、1 手は約 1,800 クロックで決まる。
//
// RUP の行のうち、次に答える。
//   SB・SW         対局の始まり (SB なら最初の手を打つ)
//   MOxy・PA       相手の手・パス。自分の手を打つ (打てなければ PA)。対局中でなければ何もしない
//   PI・VE・CA     +PI・+VE02greedy・+CA ... を返す
//   EB・EW・ED     対局の終わり。返事はしない
//   BO・空の行     何もしない
//   それ以外       -00 を返す (改行が CR+LF でない行も)
`default_nettype none

module reversi_top (
    input  wire clk,      // 27 MHz
    input  wire rst_n,
    input  wire uart_rx,
    output wire uart_tx
);
    localparam integer CLKS_PER_BIT = 234;  // 27 MHz / 115200 bps

    localparam [63:0] FILE_A = 64'h0101010101010101;
    localparam [63:0] FILE_H = 64'h8080808080808080;
    // 初期局面: d4・e5 が白、e4・d5 が黒
    localparam [63:0] INIT_BLACK = (64'd1 << 28) | (64'd1 << 35);
    localparam [63:0] INIT_WHITE = (64'd1 << 27) | (64'd1 << 36);

    // 送る行の本文 (CR+LF は後で足す)
    localparam integer VE_LEN = 11;
    localparam [8*VE_LEN-1:0] VE_TEXT = "+VE02greedy";
    // BO は受け取っても何もしないので、一覧には入れない
    localparam integer CA_LEN = 33;
    localparam [8*CA_LEN-1:0] CA_TEXT = "+CA PI VE CA SB SW MO PA EB EW ED";

    localparam [2:0] MSG_MO  = 3'd0;
    localparam [2:0] MSG_PA  = 3'd1;
    localparam [2:0] MSG_PI  = 3'd2;
    localparam [2:0] MSG_VE  = 3'd3;
    localparam [2:0] MSG_CA  = 3'd4;
    localparam [2:0] MSG_ERR = 3'd5;

    localparam [2:0] S_IDLE      = 3'd0;
    localparam [2:0] S_SCAN      = 3'd1;
    localparam [2:0] S_SCAN_DONE = 3'd2;
    localparam [2:0] S_SEND      = 3'd3;
    localparam [2:0] S_COMMIT    = 3'd4;

    localparam MODE_THINK = 1'b0;  // 自分の合法手を探す
    localparam MODE_APPLY = 1'b1;  // 打った手で石を返す

    localparam [2:0] LAST_FILL_STEP = 3'd5;  // 一直線に並ぶ相手の石は最大 6 個

    // ---------------------------------------------------------------
    // 盤の計算に使う関数
    // ---------------------------------------------------------------

    // 盤を 1 マスずらす。左右の端で回り込んだビットは消す
    function [63:0] shift_dir(input [63:0] b, input [2:0] d);
        case (d)
            3'd0:    shift_dir = (b << 1) & ~FILE_A;  // 右
            3'd1:    shift_dir = (b >> 1) & ~FILE_H;  // 左
            3'd2:    shift_dir = b << 8;              // 下
            3'd3:    shift_dir = b >> 8;              // 上
            3'd4:    shift_dir = (b << 9) & ~FILE_A;  // 右下
            3'd5:    shift_dir = (b << 7) & ~FILE_H;  // 左下
            3'd6:    shift_dir = (b >> 7) & ~FILE_A;  // 右上
            default: shift_dir = (b >> 9) & ~FILE_H;  // 左上
        endcase
    endfunction

    // 一番小さい番号の 1 のビットの番号
    function [5:0] lowest_index(input [63:0] b);
        integer i;
        begin
            lowest_index = 6'd0;
            for (i = 63; i >= 0; i = i - 1) begin
                if (b[i]) lowest_index = i[5:0];
            end
        end
    endfunction

    // 1 のビットの数
    function [6:0] popcount(input [63:0] b);
        integer i;
        begin
            popcount = 7'd0;
            for (i = 0; i < 64; i = i + 1) begin
                popcount = popcount + {6'd0, b[i]};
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
    // 行の受け取り。行の頭の 4 文字と長さだけを覚える。
    // 改行は CR+LF だけを認める。LF だけ・CR だけの行は、違反の行 (lbad) として渡す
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
                end else begin
                    if (prev_cr) bad <= 1'b1;  // CR のあとに LF 以外が来た
                    if (rx_data != 8'h0D) begin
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
    // 盤と、手を決める処理
    // ---------------------------------------------------------------
    reg  [2:0]  state;
    reg         playing;       // 対局中 (SB・SW から EB・EW・ED まで)
    reg  [63:0] me, op;        // 自分の石・相手の石
    reg         mode;          // MODE_THINK / MODE_APPLY
    reg         apply_mine;    // MODE_APPLY で、自分の手を打つとき 1
    reg  [5:0]  move_index;
    reg  [2:0]  dir;
    reg  [2:0]  step;
    reg  [63:0] run;           // 今の方向に続く相手の石
    reg  [63:0] acc;           // THINK: 合法手 / APPLY: 返す石
    reg  [63:0] cand;          // まだ試していない合法手
    reg  [5:0]  best_index;    // 今までで一番多く返る手
    reg  [6:0]  best_count;    // その手で返る石の数
    reg  [63:0] best_flips;    // その手で返る石
    reg  [2:0]  msg;
    reg  [5:0]  msg_pos;

    wire        mover_is_me = (mode == MODE_THINK) || apply_mine;
    wire [63:0] mover       = mover_is_me ? me : op;  // 打つ側の石
    wire [63:0] filler      = mover_is_me ? op : me;  // 返される側の石
    wire [63:0] move_bit    = 64'd1 << move_index;
    wire [63:0] seed        = (mode == MODE_THINK) ? me : move_bit;
    wire [63:0] empty       = ~(me | op);
    wire [63:0] shifted     = shift_dir((step == 3'd0) ? seed : run, dir);
    wire [6:0]  acc_count   = popcount(acc);
    wire [63:0] best_bit    = 64'd1 << best_index;

    assign line_taken = (state == S_IDLE) && line_ready;

    // 送る行の長さ (CR+LF を除く) と、pos 文字目
    function [5:0] body_len(input [2:0] m);
        case (m)
            MSG_MO:  body_len = 6'd4;
            MSG_PA:  body_len = 6'd2;
            MSG_VE:  body_len = VE_LEN[5:0];
            MSG_CA:  body_len = CA_LEN[5:0];
            default: body_len = 6'd3;  // +PI・-00
        endcase
    endfunction

    function [7:0] body_byte(input [2:0] m, input [5:0] pos, input [5:0] mv);
        case (m)
            MSG_MO: case (pos)
                6'd0:    body_byte = "M";
                6'd1:    body_byte = "O";
                6'd2:    body_byte = "a" + {5'd0, mv[2:0]};
                default: body_byte = "1" + {5'd0, mv[5:3]};
            endcase
            MSG_PA:  body_byte = (pos == 6'd0) ? "P" : "A";
            MSG_PI:  body_byte = (pos == 6'd0) ? "+" : (pos == 6'd1) ? "P" : "I";
            MSG_VE:  body_byte = VE_TEXT[8 * (VE_LEN - 1 - {26'd0, pos}) +: 8];
            MSG_CA:  body_byte = CA_TEXT[8 * (CA_LEN - 1 - {26'd0, pos}) +: 8];
            default: body_byte = (pos == 6'd0) ? "-" : "0";
        endcase
    endfunction

    wire [5:0] cur_len  = body_len(msg);
    wire [7:0] cur_byte = (msg_pos < cur_len) ? body_byte(msg, msg_pos, move_index)
                        : (msg_pos == cur_len) ? 8'h0D : 8'h0A;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            state      <= S_IDLE;
            playing    <= 1'b0;
            me         <= 64'd0;
            op         <= 64'd0;
            mode       <= MODE_THINK;
            apply_mine <= 1'b0;
            move_index <= 6'd0;
            dir        <= 3'd0;
            step       <= 3'd0;
            run        <= 64'd0;
            acc        <= 64'd0;
            cand       <= 64'd0;
            best_index <= 6'd0;
            best_count <= 7'd0;
            best_flips <= 64'd0;
            msg        <= MSG_ERR;
            msg_pos    <= 6'd0;
            tx_start   <= 1'b0;
            tx_data    <= 8'd0;
        end else begin
            tx_start <= 1'b0;
            case (state)
                S_IDLE: begin
                    if (line_ready) begin
                        dir  <= 3'd0;
                        step <= 3'd0;
                        acc  <= 64'd0;
                        msg_pos <= 6'd0;
                        if (lbad) begin
                            msg   <= MSG_ERR;
                            state <= S_SEND;
                        end else if (is_sb || is_sw) begin
                            playing <= 1'b1;
                            me <= is_sb ? INIT_BLACK : INIT_WHITE;
                            op <= is_sb ? INIT_WHITE : INIT_BLACK;
                            if (is_sb) begin
                                mode  <= MODE_THINK;
                                state <= S_SCAN;
                            end
                        end else if ((is_mo || is_pa) && !playing) begin
                            state <= S_IDLE;  // 対局中でないときの MO・PA は黙って捨てる
                        end else if (is_mo) begin
                            move_index <= mo_index;
                            mode       <= MODE_APPLY;
                            apply_mine <= 1'b0;
                            state      <= S_SCAN;
                        end else if (is_pa) begin
                            mode  <= MODE_THINK;
                            state <= S_SCAN;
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
                            state <= S_IDLE;
                        end else begin
                            msg   <= MSG_ERR;
                            state <= S_SEND;
                        end
                    end
                end

                // 1 方向を 7 クロックで調べる
                //   step 0      : 打つ側の石 (または打った手) の隣の、相手の石
                //   step 1〜5   : 相手の石が続く限り伸ばす
                //   step 6      : 並びの先を見る
                S_SCAN: begin
                    if (step == 3'd0) begin
                        run  <= shifted & filler;
                        step <= step + 1'b1;
                    end else if (step <= LAST_FILL_STEP) begin
                        run  <= run | (shifted & filler);
                        step <= step + 1'b1;
                    end else begin
                        if (mode == MODE_THINK) begin
                            acc <= acc | (shifted & empty);   // 並びの先が空き = 合法手
                        end else if (|(shifted & mover)) begin
                            acc <= acc | run;                 // 並びの先が自分の石 = 返る
                        end
                        step <= 3'd0;
                        dir  <= dir + 1'b1;
                        if (dir == 3'd7) state <= S_SCAN_DONE;
                    end
                end

                S_SCAN_DONE: begin
                    dir  <= 3'd0;
                    step <= 3'd0;
                    acc  <= 64'd0;
                    if (mode == MODE_THINK) begin
                        if (acc == 64'd0) begin
                            msg   <= MSG_PA;
                            state <= S_SEND;
                        end else begin
                            // 合法手を、番号の小さい順に 1 つずつ試す
                            move_index <= lowest_index(acc);
                            cand       <= acc & (acc - 64'd1);  // 一番下の 1 を消す
                            best_count <= 7'd0;
                            mode       <= MODE_APPLY;
                            apply_mine <= 1'b1;
                            state      <= S_SCAN;
                        end
                    end else if (apply_mine) begin
                        // acc は、試した手で返る石。今までの一番より多ければ覚える
                        if (acc_count > best_count) begin
                            best_index <= move_index;
                            best_count <= acc_count;
                            best_flips <= acc;
                        end
                        if (cand == 64'd0) begin
                            state <= S_COMMIT;
                        end else begin
                            move_index <= lowest_index(cand);
                            cand       <= cand & (cand - 64'd1);
                            state      <= S_SCAN;
                        end
                    end else begin
                        op    <= op | move_bit | acc;
                        me    <= me & ~acc;
                        mode  <= MODE_THINK;
                        state <= S_SCAN;
                    end
                end

                // 覚えた手を打つ
                S_COMMIT: begin
                    me         <= me | best_bit | best_flips;
                    op         <= op & ~best_flips;
                    move_index <= best_index;
                    msg        <= MSG_MO;
                    state      <= S_SEND;
                end

                default: begin  // S_SEND: 1 文字ずつ送り、最後に CR+LF
                    if (!tx_busy && !tx_start) begin
                        tx_data  <= cur_byte;
                        tx_start <= 1'b1;
                        msg_pos  <= msg_pos + 1'b1;
                        if (msg_pos == cur_len + 6'd1) state <= S_IDLE;
                    end
                end
            endcase
        end
    end

endmodule

`default_nettype wire
