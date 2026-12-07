/**
 * IPv4 のサブネット (CIDR) の計算。
 *
 * アドレスは 32ビットの符号なし整数 (0〜4294967295) で扱う。
 * JavaScript のビット演算は符号つき 32ビットになるので、結果は >>> 0 で符号なしに戻す
 */

export interface Subnet {
  /** 入力したアドレス */
  address: number;
  /** プレフィックス長 (/28 の 28) */
  prefix: number;
  mask: number;
  wildcard: number;
  /** ネットワークアドレス (範囲の先頭) */
  network: number;
  /** ブロードキャストアドレス (範囲の最後) */
  broadcast: number;
  /** 機器に割り当てられる最初と最後のアドレス */
  firstHost: number;
  lastHost: number;
  /** アドレスの総数 */
  total: number;
  /** 機器に割り当てられるアドレスの数 */
  usable: number;
}

const u32 = (n: number) => n >>> 0;

/** プレフィックス長からサブネットマスク (/28 → 255.255.255.240) */
export const prefixToMask = (prefix: number) => (prefix === 0 ? 0 : u32(0xffffffff << (32 - prefix)));

/** サブネットマスクからプレフィックス長 (1 が左から続いていないマスクは null) */
export function maskToPrefix(mask: number): number | null {
  for (let p = 0; p <= 32; p++) if (prefixToMask(p) === mask) return p;
  return null;
}

/** 192.168.0.1 の形を数にする (読めなければ null) */
export function parseIpv4(text: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text.normalize("NFKC").trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return u32(((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

export const formatIpv4 = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");

/** 32ビットを、8ビットずつ . で区切った2進数にする */
export const toBinary = (n: number) =>
  [24, 16, 8, 0].map((s) => ((n >>> s) & 255).toString(2).padStart(8, "0")).join(".");

/** アドレスとプレフィックス長から、範囲を求める */
export function calcSubnet(address: number, prefix: number): Subnet {
  const mask = prefixToMask(prefix);
  const network = u32(address & mask);
  const broadcast = u32(network | ~mask);
  const total = 2 ** (32 - prefix);
  // /31 は2台をつなぐ専用 (RFC 3021) で、2つとも使える。/32 はその1台だけ
  const special = prefix >= 31;
  return {
    address,
    prefix,
    mask,
    wildcard: u32(~mask),
    network,
    broadcast,
    firstHost: special ? network : network + 1,
    lastHost: special ? broadcast : broadcast - 1,
    total,
    usable: special ? total : total - 2,
  };
}

/**
 * 入力を読む。次の書き方を受け付ける。
 * - 192.168.82.32/28
 * - 192.168.82.32/255.255.255.240 ・ 192.168.82.32 255.255.255.240
 * - 192.168.82.32 /28 (空白があってもよい)
 * - 192.168.82.32 だけ (/32 とみなす)
 */
export function parseCidr(input: string): { address: number; prefix: number } {
  const s = input.normalize("NFKC").trim().replace(/\s*\/\s*/, "/");
  if (s === "") throw new Error("192.168.1.0/24 のように入力してください");
  const m = /^([\d.]+)(?:[/\s]+([\d.]+))?$/.exec(s);
  if (!m) throw new Error("192.168.1.0/24 や 192.168.1.0 255.255.255.0 のように入力してください");
  const address = parseIpv4(m[1]);
  if (address === null) throw new Error(`「${m[1]}」は IPv4 アドレスとして読めません (0〜255 の数を4つ、. で区切ります)`);
  if (m[2] === undefined) return { address, prefix: 32 };

  if (/^\d{1,2}$/.test(m[2])) {
    const prefix = Number(m[2]);
    if (prefix > 32) throw new Error("プレフィックス長は 0〜32 で入力してください");
    return { address, prefix };
  }
  const mask = parseIpv4(m[2]);
  if (mask === null) throw new Error(`「${m[2]}」はサブネットマスクとして読めません`);
  const prefix = maskToPrefix(mask);
  if (prefix === null) throw new Error(`「${m[2]}」は、1 が左から続いていないため、サブネットマスクとして使えません`);
  return { address, prefix };
}

/** そのアドレスが範囲に入るか */
export const contains = (net: Subnet, address: number) => u32(address & net.mask) === net.network;

/** 範囲を、より長いプレフィックスで分けたときの一覧 (多すぎるときは limit 件まで) */
export function splitSubnet(net: Subnet, newPrefix: number, limit = 256): { list: Subnet[]; count: number } {
  const count = 2 ** (newPrefix - net.prefix);
  const size = 2 ** (32 - newPrefix);
  const list: Subnet[] = [];
  for (let i = 0; i < Math.min(count, limit); i++) list.push(calcSubnet(net.network + i * size, newPrefix));
  return { list, count };
}

export interface AddressKind {
  label: string;
  /** そのアドレスが入っている、決まった範囲 */
  block: string;
  /** インターネットから直接届くアドレスか */
  global: boolean;
}

export interface AddressBlock {
  cidr: string;
  label: string;
  /** どんなときに使う・見かけるか */
  use: string;
  /** 社内や家庭で自由に使える範囲 (プライベートアドレス) か */
  private: boolean;
}

/** 決まった用途の範囲 (RFC 6890 など)。上から順に当てはめる */
export const ADDRESS_BLOCKS: AddressBlock[] = [
  { cidr: "10.0.0.0/8", label: "プライベート (社内・家庭用)", use: "大きな社内ネットワーク、AWS の VPC など", private: true },
  { cidr: "172.16.0.0/12", label: "プライベート (社内・家庭用)", use: "社内ネットワーク、Docker (172.17.0.0/16 など)。172.16〜172.31 までで、172.32 からは違う", private: true },
  { cidr: "192.168.0.0/16", label: "プライベート (社内・家庭用)", use: "家庭のルーター (192.168.0.x・192.168.1.x など)、小さな事務所", private: true },
  { cidr: "127.0.0.0/8", label: "ループバック (自分自身)", use: "自分のパソコン自身をさす。localhost は 127.0.0.1", private: false },
  { cidr: "169.254.0.0/16", label: "リンクローカル (自動で割り当てられるもの)", use: "DHCP からアドレスをもらえなかったときに自動で付く。これになっていたら、つながっていないことが多い。AWS のメタデータ (169.254.169.254) もここ", private: false },
  { cidr: "100.64.0.0/10", label: "共有アドレス (プロバイダの CGNAT 用)", use: "プロバイダが利用者に配るのに使う。Tailscale などの VPN も使う", private: false },
  { cidr: "0.0.0.0/8", label: "このネットワーク (特別な用途)", use: "0.0.0.0 は「アドレスが決まっていない」「すべてのアドレスで待ち受ける」の意味", private: false },
  { cidr: "192.0.2.0/24", label: "説明書用 (TEST-NET-1)", use: "本や説明書の例に使う。実際には使われない", private: false },
  { cidr: "198.51.100.0/24", label: "説明書用 (TEST-NET-2)", use: "本や説明書の例に使う。実際には使われない", private: false },
  { cidr: "203.0.113.0/24", label: "説明書用 (TEST-NET-3)", use: "本や説明書の例に使う。実際には使われない", private: false },
  { cidr: "198.18.0.0/15", label: "性能試験用", use: "ネットワーク機器の性能を試すときに使う", private: false },
  { cidr: "224.0.0.0/4", label: "マルチキャスト", use: "複数の相手に同時に送るときのあて先", private: false },
  { cidr: "255.255.255.255/32", label: "ブロードキャスト (全体あて)", use: "同じネットワークの全員あて", private: false },
  { cidr: "240.0.0.0/4", label: "予約済み (使われていない)", use: "将来のために取ってあり、使われていない", private: false },
];

/** そのアドレスが入っている決まった範囲 (なければ null) */
export function findBlock(address: number): AddressBlock | null {
  for (const k of ADDRESS_BLOCKS) {
    const { address: a, prefix } = parseCidr(k.cidr);
    if (u32(address & prefixToMask(prefix)) === a) return k;
  }
  return null;
}

/** アドレスの種類 (プライベートかどうかなど) */
export function addressKind(address: number): AddressKind {
  const k = findBlock(address);
  if (k) return { label: k.label, block: k.cidr, global: false };
  return { label: "グローバル (インターネットで使われるアドレス)", block: "", global: true };
}

/** AWS が各サブネットで予約するアドレス (先頭の4つと最後の1つ) */
export interface AwsSubnet {
  /** VPC やサブネットに使える大きさか (/16〜/28) */
  sizeOk: boolean;
  reserved: { address: number; note: string }[];
  firstUsable: number;
  lastUsable: number;
  usable: number;
}

export const AWS_MIN_PREFIX = 16;
export const AWS_MAX_PREFIX = 28;

/** AWS の VPC でサブネットとして使うときの、予約されるアドレスと使える数 */
export function awsSubnet(net: Subnet): AwsSubnet {
  const sizeOk = net.prefix >= AWS_MIN_PREFIX && net.prefix <= AWS_MAX_PREFIX;
  if (!sizeOk) return { sizeOk, reserved: [], firstUsable: net.network, lastUsable: net.broadcast, usable: 0 };
  return {
    sizeOk,
    reserved: [
      { address: net.network, note: "ネットワークアドレス" },
      { address: net.network + 1, note: "VPC のルーター" },
      { address: net.network + 2, note: "DNS 用 (Amazon が用意する DNS サーバー)" },
      { address: net.network + 3, note: "将来のための予約" },
      { address: net.broadcast, note: "ブロードキャストアドレス (VPC では使えないが、予約される)" },
    ],
    firstUsable: net.network + 4,
    lastUsable: net.broadcast - 1,
    usable: net.total - 5,
  };
}
