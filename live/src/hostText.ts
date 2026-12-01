// 対局を動かしている PC の情報の 1 行。手元のライブのページと、Pages のライブのページの両方が使う。
import type { HostInfo } from "../shared/progress.ts";

/** 対局を動かしている PC の情報を、1 行にする。 */
export function hostText(host: HostInfo): string {
  const gib = host.memoryBytes / 2 ** 30;
  const parts = [
    `PC: ${host.name}`,
    `CPU: ${host.cpu} × ${host.cores}`,
    ...(host.bogomips !== null ? [`BogoMIPS ${host.bogomips.toFixed(0)}`] : []),
    `メモリ ${gib >= 10 ? gib.toFixed(0) : gib.toFixed(1)} GiB`,
    host.os,
  ];
  return parts.join(" · ");
}
