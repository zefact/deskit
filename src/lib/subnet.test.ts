import { describe, expect, it } from "vitest";
import {
  addressKind,
  awsSubnet,
  calcSubnet,
  contains,
  formatIpv4,
  maskToPrefix,
  parseCidr,
  parseIpv4,
  prefixToMask,
  splitSubnet,
  toBinary,
} from "./subnet";

const ip = (s: string) => parseIpv4(s)!;
const net = (s: string) => {
  const { address, prefix } = parseCidr(s);
  return calcSubnet(address, prefix);
};

describe("アドレスの読み書き", () => {
  it("IPv4 アドレス", () => {
    expect(formatIpv4(ip("192.168.82.32"))).toBe("192.168.82.32");
    expect(ip("255.255.255.255")).toBe(4294967295);
    expect(ip("0.0.0.0")).toBe(0);
    expect(parseIpv4("１９２.１６８.０.１")).toBe(ip("192.168.0.1"));
    expect(parseIpv4("256.0.0.1")).toBeNull();
    expect(parseIpv4("1.2.3")).toBeNull();
    expect(parseIpv4("a.b.c.d")).toBeNull();
  });

  it("マスクとプレフィックス長", () => {
    expect(formatIpv4(prefixToMask(28))).toBe("255.255.255.240");
    expect(formatIpv4(prefixToMask(0))).toBe("0.0.0.0");
    expect(formatIpv4(prefixToMask(32))).toBe("255.255.255.255");
    expect(maskToPrefix(ip("255.255.255.240"))).toBe(28);
    expect(maskToPrefix(ip("255.0.255.0"))).toBeNull();
  });

  it("2進数", () => {
    expect(toBinary(ip("192.168.82.32"))).toBe("11000000.10101000.01010010.00100000");
  });
});

describe("parseCidr", () => {
  it("いろいろな書き方", () => {
    for (const s of ["192.168.82.32/28", "192.168.82.32 / 28", "192.168.82.32/255.255.255.240", "192.168.82.32 255.255.255.240", "１９２.１６８.８２.３２／２８"]) {
      expect(parseCidr(s)).toEqual({ address: ip("192.168.82.32"), prefix: 28 });
    }
    expect(parseCidr("10.0.0.1")).toEqual({ address: ip("10.0.0.1"), prefix: 32 });
  });

  it("読めないもの", () => {
    expect(() => parseCidr("")).toThrow();
    expect(() => parseCidr("192.168.1.0/33")).toThrow("0〜32");
    expect(() => parseCidr("192.168.1.300/24")).toThrow("読めません");
    expect(() => parseCidr("192.168.1.0 255.0.255.0")).toThrow("続いていない");
    expect(() => parseCidr("example.com")).toThrow();
  });
});

describe("calcSubnet", () => {
  it("192.168.82.32/28", () => {
    const n = net("192.168.82.32/28");
    expect(formatIpv4(n.network)).toBe("192.168.82.32");
    expect(formatIpv4(n.broadcast)).toBe("192.168.82.47");
    expect(formatIpv4(n.firstHost)).toBe("192.168.82.33");
    expect(formatIpv4(n.lastHost)).toBe("192.168.82.46");
    expect(formatIpv4(n.mask)).toBe("255.255.255.240");
    expect(formatIpv4(n.wildcard)).toBe("0.0.0.15");
    expect(n.total).toBe(16);
    expect(n.usable).toBe(14);
  });

  it("範囲の途中のアドレスを入れても、そのネットワークを求める", () => {
    const n = net("192.168.82.40/28");
    expect(formatIpv4(n.network)).toBe("192.168.82.32");
    expect(formatIpv4(n.address)).toBe("192.168.82.40");
  });

  it("端のプレフィックス", () => {
    const all = net("0.0.0.0/0");
    expect(formatIpv4(all.broadcast)).toBe("255.255.255.255");
    expect(all.total).toBe(4294967296);
    const p2p = net("10.0.0.0/31");
    expect([formatIpv4(p2p.firstHost), formatIpv4(p2p.lastHost), p2p.usable]).toEqual(["10.0.0.0", "10.0.0.1", 2]);
    const host = net("10.0.0.5/32");
    expect([formatIpv4(host.firstHost), formatIpv4(host.lastHost), host.usable]).toEqual(["10.0.0.5", "10.0.0.5", 1]);
    const big = net("255.255.255.0/24");
    expect(formatIpv4(big.broadcast)).toBe("255.255.255.255");
  });
});

describe("範囲に入るか・分ける", () => {
  it("contains", () => {
    const n = net("192.168.82.32/28");
    expect(contains(n, ip("192.168.82.47"))).toBe(true);
    expect(contains(n, ip("192.168.82.48"))).toBe(false);
    expect(contains(n, ip("192.168.82.31"))).toBe(false);
  });

  it("splitSubnet", () => {
    const { list, count } = splitSubnet(net("192.168.82.0/24"), 28);
    expect(count).toBe(16);
    expect(list.map((s) => formatIpv4(s.network)).slice(0, 3)).toEqual(["192.168.82.0", "192.168.82.16", "192.168.82.32"]);
    expect(formatIpv4(list[15].broadcast)).toBe("192.168.82.255");
    expect(splitSubnet(net("10.0.0.0/8"), 24, 100).list).toHaveLength(100);
  });
});

describe("addressKind", () => {
  it("種類", () => {
    expect(addressKind(ip("192.168.82.32"))).toMatchObject({ block: "192.168.0.0/16", global: false });
    expect(addressKind(ip("172.31.255.1")).block).toBe("172.16.0.0/12");
    expect(addressKind(ip("172.32.0.1")).global).toBe(true);
    expect(addressKind(ip("127.0.0.1")).block).toBe("127.0.0.0/8");
    expect(addressKind(ip("8.8.8.8")).global).toBe(true);
    expect(addressKind(ip("255.255.255.255")).block).toBe("255.255.255.255/32");
    expect(addressKind(ip("240.0.0.1")).block).toBe("240.0.0.0/4");
    expect(addressKind(ip("169.254.169.254")).block).toBe("169.254.0.0/16");
  });
});

describe("awsSubnet", () => {
  it("先頭の4つと最後の1つが予約される", () => {
    const a = awsSubnet(net("10.0.0.0/24"));
    expect(a.sizeOk).toBe(true);
    expect(a.reserved.map((r) => formatIpv4(r.address))).toEqual(["10.0.0.0", "10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.255"]);
    expect([formatIpv4(a.firstUsable), formatIpv4(a.lastUsable), a.usable]).toEqual(["10.0.0.4", "10.0.0.254", 251]);
    expect(awsSubnet(net("192.168.82.32/28")).usable).toBe(11);
  });

  it("/16〜/28 の外は使えない", () => {
    expect(awsSubnet(net("10.0.0.0/15")).sizeOk).toBe(false);
    expect(awsSubnet(net("10.0.0.0/29")).sizeOk).toBe(false);
    expect(awsSubnet(net("10.0.0.0/16")).usable).toBe(65531);
  });
});
