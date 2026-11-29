// UART の受信器 (8N1)。1 バイト受け取るたびに valid を 1 クロックだけ 1 にする。
// CLKS_PER_BIT は 1 ビットのクロック数。27 MHz・115200 bps なら 234。
`default_nettype none

module uart_rx #(
    parameter integer CLKS_PER_BIT = 234
) (
    input  wire       clk,
    input  wire       rst_n,
    input  wire       rx,
    output reg  [7:0] data,
    output reg        valid
);
    localparam integer CW = $clog2(CLKS_PER_BIT);
    localparam integer FULL_BIT_I = CLKS_PER_BIT - 1;
    localparam [CW-1:0] FULL_BIT = FULL_BIT_I[CW-1:0];
    localparam integer HALF_BIT_I = CLKS_PER_BIT / 2;
    localparam [CW-1:0] HALF_BIT = HALF_BIT_I[CW-1:0];

    localparam [1:0] S_IDLE  = 2'd0;
    localparam [1:0] S_START = 2'd1;
    localparam [1:0] S_DATA  = 2'd2;
    localparam [1:0] S_STOP  = 2'd3;

    // 外から来る信号を 2 段の FF でクロックに揃える
    reg rx_meta, rx_sync;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            rx_meta <= 1'b1;
            rx_sync <= 1'b1;
        end else begin
            rx_meta <= rx;
            rx_sync <= rx_meta;
        end
    end

    reg [1:0]    state;
    reg [CW-1:0] count;
    reg [2:0]    bit_index;
    reg [7:0]    shift;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            state     <= S_IDLE;
            count     <= {CW{1'b0}};
            bit_index <= 3'd0;
            shift     <= 8'd0;
            data      <= 8'd0;
            valid     <= 1'b0;
        end else begin
            valid <= 1'b0;
            case (state)
                S_IDLE: begin
                    if (!rx_sync) begin
                        state <= S_START;
                        count <= {CW{1'b0}};
                    end
                end
                S_START: begin
                    // スタートビットの真ん中でもう一度 0 かを見る
                    if (count == HALF_BIT) begin
                        if (!rx_sync) begin
                            state     <= S_DATA;
                            count     <= {CW{1'b0}};
                            bit_index <= 3'd0;
                        end else begin
                            state <= S_IDLE;
                        end
                    end else begin
                        count <= count + 1'b1;
                    end
                end
                S_DATA: begin
                    if (count == FULL_BIT) begin
                        count <= {CW{1'b0}};
                        shift <= {rx_sync, shift[7:1]};  // 下位ビットから届く
                        if (bit_index == 3'd7) begin
                            state <= S_STOP;
                        end
                        bit_index <= bit_index + 1'b1;
                    end else begin
                        count <= count + 1'b1;
                    end
                end
                default: begin  // S_STOP
                    if (count == FULL_BIT) begin
                        state <= S_IDLE;
                        if (rx_sync) begin  // ストップビットが 1 のときだけ受け取る
                            data  <= shift;
                            valid <= 1'b1;
                        end
                    end else begin
                        count <= count + 1'b1;
                    end
                end
            endcase
        end
    end
endmodule

`default_nettype wire
