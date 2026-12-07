/**
 * 数を入れる欄の読み取り。
 *
 * 入力のたびに範囲へ寄せると、「20」と打とうとして「2」を打った時点で最小値に戻され、
 * 思った数が入れられない。そこで、入力中は範囲の中の整数になったときだけ反映し、
 * 欄を離れたときに範囲の外を端へ寄せる
 */

const normalize = (text: string) => text.normalize("NFKC").replace(/[,\s]/g, "");

/** 入力中の文字が、範囲の中の整数ならその数 (それ以外は null)。全角の数字も読む */
export function parseIntInRange(text: string, min: number, max: number): number | null {
  const t = normalize(text);
  if (!/^-?\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

/** 入力を終えたときの値。範囲の外は端に寄せ、数として読めないときは元の値に戻す */
export function settleInt(text: string, min: number, max: number, fallback: number): number {
  const t = normalize(text);
  if (!/^-?\d+(\.\d+)?$/.test(t)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(Number(t))));
}
