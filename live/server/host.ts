// 対局を動かしている PC の情報 (PC 名・CPU・BogoMIPS・メモリ)。ページの見出しの下に出す。
// サーバーは手元 (127.0.0.1) にしか開かないので、PC 名がよそへ出ることはない。
import fs from "node:fs";
import os from "node:os";
import type { HostInfo } from "../shared/progress.ts";

const CPUINFO = "/proc/cpuinfo";
// x86 は「bogomips」、Arm は「BogoMIPS」と書く
const BOGOMIPS_PATTERN = /^bogomips\s*:\s*([0-9.]+)/im;

/** /proc/cpuinfo の中身から、BogoMIPS (最初の CPU の分) を取り出す。無ければ null。 */
export function parseBogomips(cpuinfo: string): number | null {
  const match = BOGOMIPS_PATTERN.exec(cpuinfo);
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function readBogomips(): number | null {
  try {
    return parseBogomips(fs.readFileSync(CPUINFO, "utf8"));
  } catch {
    return null; // Linux でなければ無い
  }
}

/** いまの PC の情報を集める。 */
export function hostInfo(): HostInfo {
  const cpus = os.cpus();
  return {
    name: os.hostname(),
    cpu: cpus[0]?.model.trim() ?? "",
    cores: cpus.length,
    bogomips: readBogomips(),
    memoryBytes: os.totalmem(),
    os: `${os.type()} ${os.release()}`,
  };
}
