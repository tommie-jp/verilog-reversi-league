// 8 方向を同時に調べて、合法手か、打った手で返る石を求める。
//
// 方向ごとに「種から相手の石が続く並び」(run) を 1 本ずつ持ち、1 クロックに STEPS マスずつ伸ばす。
// 一直線に並ぶ相手の石は最大 6 個なので、STEPS = 6 なら start の次のクロックに done になる。
// done の間は、出力がそのまま読める。
//   合法手を求める:   seed = 打つ側の石 (mover)。moves に合法手が出る
//   返る石を求める:   seed = 打つマス (1 ビット)。flips に返る石が出る
// mover と other は、start から結果を読み終えるまで変えない。seed は start のクロックだけ使う。
`default_nettype none

module ray_fill #(
    parameter integer STEPS = 6  // 1 クロックに伸ばすマスの数 (1・2・3・6 のどれか)
) (
    input  wire        clk,
    input  wire        rst_n,
    input  wire        start,
    input  wire [63:0] mover,   // 打つ側の石
    input  wire [63:0] other,   // 返される側の石
    input  wire [63:0] seed,
    output wire        done,
    output wire [63:0] moves,
    output wire [63:0] flips
);
    localparam [63:0] FILE_A   = 64'h0101010101010101;
    localparam [63:0] FILE_H   = 64'h8080808080808080;
    localparam [2:0]  MAX_RUN  = 3'd6;  // 一直線に並ぶ相手の石の数の最大
    localparam [2:0]  STEP_INC = STEPS[2:0];

    // 盤を 1 マスずらす。左右の端で回り込んだビットは消す (examples/01-verilog-legal-min と同じ)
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

    // 並び r を、d の方向に相手の石 o が続く限り n マス伸ばす
    function [63:0] extend(input [63:0] r, input [63:0] o, input [2:0] d, input integer n);
        integer i;
        begin
            extend = r;
            for (i = 0; i < n; i = i + 1) begin
                extend = extend | (shift_dir(extend, d) & o);
            end
        end
    endfunction

    reg [2:0] count;  // 0 = 動いていない、1〜6 = 伸ばしたマスの数
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n)                      count <= 3'd0;
        else if (start)                  count <= STEP_INC;
        else if (count != 3'd0 && !done) count <= count + STEP_INC;
    end
    assign done = (count == MAX_RUN);
    wire filling = (count != 3'd0) && !done;

    wire [63:0] empty = ~(mover | other);
    wire [63:0] move_part [0:7];
    wire [63:0] flip_part [0:7];

    genvar g;
    generate
        for (g = 0; g < 8; g = g + 1) begin : g_dir
            localparam [2:0] DIR = g;
            reg  [63:0] run;
            wire [63:0] beyond = shift_dir(run, DIR);  // 並びの 1 つ先
            always @(posedge clk) begin
                if (start)        run <= extend(shift_dir(seed, DIR) & other, other, DIR, STEPS - 1);
                else if (STEPS < 6 && filling) run <= extend(run, other, DIR, STEPS);  // STEPS = 6 なら使わない
            end
            // 並びの先が空きなら合法手、自分の石なら並びが返る
            assign move_part[g] = beyond & empty;
            assign flip_part[g] = (|(beyond & mover)) ? run : 64'd0;
        end
    endgenerate

    assign moves = move_part[0] | move_part[1] | move_part[2] | move_part[3]
                 | move_part[4] | move_part[5] | move_part[6] | move_part[7];
    assign flips = flip_part[0] | flip_part[1] | flip_part[2] | flip_part[3]
                 | flip_part[4] | flip_part[5] | flip_part[6] | flip_part[7];
endmodule

`default_nettype wire
