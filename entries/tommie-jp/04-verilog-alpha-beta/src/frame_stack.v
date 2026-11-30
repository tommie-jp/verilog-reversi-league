// αβ 法の読みの道筋を積むスタック。1 段に、親の局面と調べかけの状態 (フレーム) を 1 つ置く。
// 書き込みと読み出しのアドレスが別々の RAM。読み出しは 1 クロック遅れて出る。
// ram_style = "block" は、LUT やフリップフロップではなくブロック RAM に載せるための指定。
`default_nettype none

module frame_stack #(
    parameter integer W  = 273,  // 1 段のビット数
    parameter integer AW = 7     // 段の数は 2 の AW 乗
) (
    input  wire          clk,
    input  wire          we,
    input  wire [AW-1:0] waddr,
    input  wire [W-1:0]  wdata,
    input  wire [AW-1:0] raddr,
    output reg  [W-1:0]  rdata
);
    (* ram_style = "block" *) reg [W-1:0] mem [0:(1 << AW) - 1];

    always @(posedge clk) begin
        if (we) mem[waddr] <= wdata;
        rdata <= mem[raddr];
    end
endmodule

`default_nettype wire
