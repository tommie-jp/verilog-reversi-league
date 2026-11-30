// マスの重みに関わること: 局面の評価と、手を調べる順。
// 重みは 03-riscv-alpha-beta の fw/main.c と同じ (隅が高く、隅の隣が低い)。
//
//   100  -20   10    5    5   10  -20  100
//   -20  -50   -2   -2   -2   -2  -50  -20
//    10   -2   -1   -1   -1   -1   -2   10
//     5   -2   -1   -1   -1   -1   -2    5
//   (下の 4 行は上の 4 行を裏返したもの)
//
// 重みの同じマスを 1 組にし、組ごとに石を数える。数えるのは 1 クロック遅れる
// (me・op が変わった次のクロックから heuristic・disc_score が読める)。
//   heuristic   me から見た、マスの重みの合計の差
//   disc_score  me から見た、石の数の差を DISC_SCORE_SHIFT ビット左にずらしたもの (終局の評価)
// pick は、手の集まり moves のうち、最初に調べる手 (1 ビット)。
// 重みの大きい組から順に、組の中ではマスの番号の小さい順 (03 の ORDER と同じ順)。moves が 0 なら 0。
`default_nettype none

module square_weights #(
    parameter integer SW = 22  // 評価の値のビット数 (符号つき)
) (
    input  wire                 clk,
    input  wire [63:0]          me,
    input  wire [63:0]          op,
    input  wire [63:0]          moves,
    output wire signed [SW-1:0] heuristic,
    output wire signed [SW-1:0] disc_score,
    output wire [63:0]          pick
);
    localparam integer DISC_SCORE_SHIFT = 10;  // 石の差 1 個を、マスの重みの合計 (最大 928) より重くする

    // 重みの組。並びは手を調べる順 (重みの大きい順)
    localparam [63:0] M_CORNER = 64'h8100000000000081;  //  100
    localparam [63:0] M_A      = 64'h2400810000810024;  //   10
    localparam [63:0] M_B      = 64'h1800008181000018;  //    5
    localparam [63:0] M_CENTER = 64'h00003c3c3c3c0000;  //   -1
    localparam [63:0] M_RING   = 64'h003c424242423c00;  //   -2
    localparam [63:0] M_C      = 64'h4281000000008142;  //  -20
    localparam [63:0] M_X      = 64'h0042000000004200;  //  -50

    // mask の立っているマスのうち、b の石の数 (1 組は 16 マスまで)
    function [4:0] count_in(input [63:0] b, input [63:0] mask);
        integer i;
        begin
            count_in = 5'd0;
            for (i = 0; i < 64; i = i + 1) begin
                if (mask[i]) count_in = count_in + {4'd0, b[i]};
            end
        end
    endfunction

    reg [4:0] me_corner, me_a, me_b, me_center, me_ring, me_c, me_x;
    reg [4:0] op_corner, op_a, op_b, op_center, op_ring, op_c, op_x;
    always @(posedge clk) begin
        me_corner <= count_in(me, M_CORNER);  op_corner <= count_in(op, M_CORNER);
        me_a      <= count_in(me, M_A);       op_a      <= count_in(op, M_A);
        me_b      <= count_in(me, M_B);       op_b      <= count_in(op, M_B);
        me_center <= count_in(me, M_CENTER);  op_center <= count_in(op, M_CENTER);
        me_ring   <= count_in(me, M_RING);    op_ring   <= count_in(op, M_RING);
        me_c      <= count_in(me, M_C);       op_c      <= count_in(op, M_C);
        me_x      <= count_in(me, M_X);       op_x      <= count_in(op, M_X);
    end

    // 組ごとの石の差 (me - op)
    function signed [SW-1:0] diff(input [4:0] mine, input [4:0] theirs);
        diff = $signed({{(SW - 5){1'b0}}, mine}) - $signed({{(SW - 5){1'b0}}, theirs});
    endfunction

    wire signed [SW-1:0] d_corner = diff(me_corner, op_corner);
    wire signed [SW-1:0] d_a      = diff(me_a, op_a);
    wire signed [SW-1:0] d_b      = diff(me_b, op_b);
    wire signed [SW-1:0] d_center = diff(me_center, op_center);
    wire signed [SW-1:0] d_ring   = diff(me_ring, op_ring);
    wire signed [SW-1:0] d_c      = diff(me_c, op_c);
    wire signed [SW-1:0] d_x      = diff(me_x, op_x);

    // 掛け算は、シフトと足し算に書き下す (100 = 64 + 32 + 4、50 = 32 + 16 + 2 など)
    assign heuristic = (d_corner <<< 6) + (d_corner <<< 5) + (d_corner <<< 2)  //  100
                     + (d_a <<< 3) + (d_a <<< 1)                               //   10
                     + (d_b <<< 2) + d_b                                       //    5
                     - d_center                                                //   -1
                     - (d_ring <<< 1)                                          //   -2
                     - (d_c <<< 4) - (d_c <<< 2)                               //  -20
                     - (d_x <<< 5) - (d_x <<< 4) - (d_x <<< 1);                //  -50

    assign disc_score = (d_corner + d_a + d_b + d_center + d_ring + d_c + d_x) <<< DISC_SCORE_SHIFT;

    // 最初に調べる手: moves のある組のうち一番重い組で、番号の一番小さいマス
    wire [63:0] group = |(moves & M_CORNER) ? (moves & M_CORNER)
                      : |(moves & M_A)      ? (moves & M_A)
                      : |(moves & M_B)      ? (moves & M_B)
                      : |(moves & M_CENTER) ? (moves & M_CENTER)
                      : |(moves & M_RING)   ? (moves & M_RING)
                      : |(moves & M_C)      ? (moves & M_C)
                      :                       (moves & M_X);
    assign pick = group & (~group + 64'd1);  // 一番下の 1 のビットだけを残す
endmodule

`default_nettype wire
