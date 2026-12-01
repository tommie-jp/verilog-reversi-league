// このページの URL の QR コード。ヘッダーの右端の「QR」を押すと、ダイアログに出す。
// QR コードは GIF の data URL (shared/qrCode.ts) にし、<img> の src に入れる (innerHTML は使わない)。
import { qrDataUrl } from "../shared/qrCode.ts";

/** 「QR」のボタンを押すと、いまの URL (?round= なども含む) の QR コードをダイアログに出す。 */
export function setUpQr(button: HTMLButtonElement, dialog: HTMLDialogElement, image: HTMLImageElement, urlText: HTMLElement): void {
  button.addEventListener("click", () => {
    const url = location.href;
    image.src = qrDataUrl(url);
    urlText.textContent = url;
    dialog.showModal();
  });
  // ダイアログの外 (背景) を押しても閉じる
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}
