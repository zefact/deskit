/**
 * 転送時間と回線の速さの計算。
 *
 * 回線の速さは「ビット毎秒」(Mbps など)、データの量は「バイト」で数えるのがふつうで、
 * 1バイト = 8ビット。回線の速さの K・M・G は 1,000 ずつ。
 * データの量は、1KB を 1,000 バイト (macOS などの表示) と 1,024 バイト (Windows の表示) の
 * どちらで数えるかを選べるようにする
 */

export type SizeUnit = "B" | "KB" | "MB" | "GB" | "TB";
export const SIZE_UNITS: SizeUnit[] = ["B", "KB", "MB", "GB", "TB"];

/** 1KB を何バイトで数えるか */
export type SizeBase = 1000 | 1024;

export type SpeedUnit = "bps" | "Kbps" | "Mbps" | "Gbps" | "KB/s" | "MB/s" | "GB/s";
export const SPEED_UNITS: SpeedUnit[] = ["bps", "Kbps", "Mbps", "Gbps", "KB/s", "MB/s", "GB/s"];
const SPEED: Record<SpeedUnit, number> = {
  bps: 1,
  Kbps: 1e3,
  Mbps: 1e6,
  Gbps: 1e9,
  "KB/s": 8e3,
  "MB/s": 8e6,
  "GB/s": 8e9,
};

export type TimeUnit = "秒" | "分" | "時間" | "日";
export const TIME_UNITS: TimeUnit[] = ["秒", "分", "時間", "日"];
const TIME: Record<TimeUnit, number> = { 秒: 1, 分: 60, 時間: 3600, 日: 86400 };

export const toBytes = (value: number, unit: SizeUnit, base: SizeBase) => value * base ** SIZE_UNITS.indexOf(unit);
/** 速さをビット毎秒にする */
export const toBps = (value: number, unit: SpeedUnit) => value * SPEED[unit];
export const toSeconds = (value: number, unit: TimeUnit) => value * TIME[unit];

/** かかる時間 (秒)。efficiency は実際に出る速さの割合 (0〜1) */
export const transferSeconds = (bytes: number, bps: number, efficiency = 1) => (bytes * 8) / (bps * efficiency);
/** その時間で送るのに必要な速さ (ビット毎秒) */
export const requiredBps = (bytes: number, seconds: number, efficiency = 1) => (bytes * 8) / seconds / efficiency;
/** その時間で送れる量 (バイト) */
export const transferableBytes = (bps: number, seconds: number, efficiency = 1) => (bps * efficiency * seconds) / 8;

/** 「1.5」「１,０００」などを数にする。0 以下や読めないものは null */
export function parsePositive(text: string): number | null {
  const s = text.normalize("NFKC").replace(/[,\s]/g, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 有効数字3桁ほどに丸めて、末尾の 0 を消す (12.5・1.25・125) */
export function round3(n: number): string {
  const digits = n >= 100 ? 0 : n >= 10 ? 1 : 2;
  return n.toLocaleString("ja-JP", { maximumFractionDigits: digits });
}

/** バイト数を読みやすく */
export function formatBytes(bytes: number, base: SizeBase): string {
  let i = 0;
  let v = bytes;
  while (v >= base && i < SIZE_UNITS.length - 1) {
    v /= base;
    i++;
  }
  return `${round3(v)} ${SIZE_UNITS[i]}`;
}

/** ビット毎秒を読みやすく (Mbps など) */
export function formatBps(bps: number): string {
  const units = ["bps", "Kbps", "Mbps", "Gbps", "Tbps"];
  let i = 0;
  let v = bps;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${round3(v)} ${units[i]}`;
}

/** 秒数を「1時間2分3秒」のように */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  if (seconds < 0.001) return "1ミリ秒未満";
  if (seconds < 60) return `${round3(seconds)}秒`;
  let rest = Math.round(seconds);
  const days = Math.floor(rest / 86400);
  rest -= days * 86400;
  const h = Math.floor(rest / 3600);
  rest -= h * 3600;
  const m = Math.floor(rest / 60);
  const s = rest - m * 60;
  if (days >= 365) return `約${round3(days / 365)}年`;
  const parts: string[] = [];
  if (days) parts.push(`${days.toLocaleString("ja-JP")}日`);
  if (h) parts.push(`${h}時間`);
  if (m) parts.push(`${m}分`);
  // 日の単位になったら秒までは出さない
  if (s && !days) parts.push(`${s}秒`);
  return parts.join("");
}
