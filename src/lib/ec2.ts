/** EC2 への SSM 接続の画面で使う、入力の読み取りと絞り込み */

import type { Ec2Instance } from "./accountTypes";

/** i-0123456789abcdef0 の形か (Systems Manager に登録した機器の mi-… も使える) */
export const isInstanceId = (text: string) => /^m?i-[0-9a-f]{8,17}$/.test(text.trim());

/** MFA のコードの入力を、6桁までの半角数字にする (「123 456」や全角で入れても読めるように) */
export const normalizeMfaCode = (text: string) => text.normalize("NFKC").replace(/\D/g, "").slice(0, 6);

/** 保存した接続先 (新しくつないだ順に並べる) */
export interface Ec2Target {
  profile: string;
  region: string;
  id: string;
  /** 見分けるための名前 (空でもよい) */
  name: string;
}

export const isTargets = (v: unknown): v is Ec2Target[] =>
  Array.isArray(v) &&
  v.every((t) => !!t && typeof t === "object" && (["profile", "region", "id", "name"] as const).every((k) => typeof t[k] === "string"));

const same = (a: Ec2Target, b: Ec2Target) => a.profile === b.profile && a.region === b.region && a.id === b.id;

/** つないだ接続先を先頭に入れる。もうあれば先頭へ移し、名前は付けてあるものを残す */
export function rememberTarget(list: Ec2Target[], t: Ec2Target): Ec2Target[] {
  const old = list.find((x) => same(x, t));
  return [{ ...t, name: old?.name || t.name }, ...list.filter((x) => !same(x, t))];
}

export const renameTarget = (list: Ec2Target[], t: Ec2Target, name: string) =>
  list.map((x) => (same(x, t) ? { ...x, name: name.trim() } : x));

export const removeTarget = (list: Ec2Target[], t: Ec2Target) => list.filter((x) => !same(x, t));

/** プロファイルの名前を変えた・削除した (to が null) ときに、接続先も合わせる */
export const moveTargets = (list: Ec2Target[], from: string, to: string | null) =>
  to === null ? list.filter((x) => x.profile !== from) : list.map((x) => (x.profile === from ? { ...x, profile: to } : x));

/** AWS への問い合わせの回数制限に当たったときのエラーか (権限の不足ではなく、少し待てば読める) */
export const isThrottled = (error: string | null) => /Throttl|Rate exceeded|RequestLimitExceeded|TooManyRequests/i.test(error ?? "");

/** 名前・ID・IPアドレスで絞り込む (空白で区切ると、すべてに当てはまるもの) */
export function filterInstances(list: Ec2Instance[], query: string): Ec2Instance[] {
  const words = query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((i) => {
    const text = [i.name, i.id, i.ip, i.instanceType, i.os].filter(Boolean).join(" ").normalize("NFKC").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
