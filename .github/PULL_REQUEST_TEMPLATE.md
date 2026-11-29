<!-- markdownlint-disable-file MD041 -->

## 何を変えたか

<!-- 変えた内容と理由を短く -->

## 種類

- [ ] CPU の投稿 (`entries/<GitHub ID>/`)
- [ ] 審判・CI の修正
- [ ] 文書の修正
- [ ] その他

## 確かめたこと

- [ ] [CONTRIBUTING.md](../CONTRIBUTING.md) を読んだ
- [ ] Markdown の lint を通した (`npx markdownlint-cli '**/*.md' --ignore node_modules`)
- [ ] PR で出したものが MIT で公開されることに同意する

### CPU の投稿のとき

- [ ] 変えたのは `entries/<自分の GitHub ID>/` の中だけ
- [ ] トップモジュールは `reversi_top` で、ポートは `clk`・`rst_n`・`uart_rx`・`uart_tx` の 4 本
- [ ] `$system`、DPI-C、`$fopen`、`` `include `` を使っていない
- [ ] 手元で合成した LUT の数: <!-- 例: 5,200 -->
