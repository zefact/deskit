import { describe, expect, it } from "vitest";
import { parseIntInRange, settleInt } from "./intInput";

describe("parseIntInRange", () => {
  it("範囲の中の整数だけを返す", () => {
    expect(parseIntInRange("20", 4, 128)).toBe(20);
    expect(parseIntInRange("128", 4, 128)).toBe(128);
    // 「20」を打つ途中の「2」は範囲の外なので、まだ反映しない
    expect(parseIntInRange("2", 4, 128)).toBeNull();
    expect(parseIntInRange("200", 4, 128)).toBeNull();
    expect(parseIntInRange("", 4, 128)).toBeNull();
    expect(parseIntInRange("1.5", 1, 50)).toBeNull();
    expect(parseIntInRange("abc", 1, 50)).toBeNull();
  });

  it("全角の数字や空白も読む", () => {
    expect(parseIntInRange("２０", 4, 128)).toBe(20);
    expect(parseIntInRange(" 32 ", 4, 128)).toBe(32);
    expect(parseIntInRange("1,000", 1, 1000)).toBe(1000);
  });
});

describe("settleInt", () => {
  it("範囲の外は端に寄せる", () => {
    expect(settleInt("2", 4, 128, 16)).toBe(4);
    expect(settleInt("500", 4, 128, 16)).toBe(128);
    expect(settleInt("12.7", 4, 128, 16)).toBe(12);
    expect(settleInt("３０", 4, 128, 16)).toBe(30);
  });

  it("読めないときは元の値に戻す", () => {
    expect(settleInt("", 4, 128, 16)).toBe(16);
    expect(settleInt("abc", 4, 128, 16)).toBe(16);
    expect(settleInt("-", 1, 50, 5)).toBe(5);
  });
});
