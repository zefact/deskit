import { describe, expect, it } from "vitest";
import {
  formatBps,
  formatBytes,
  formatDuration,
  parsePositive,
  requiredBps,
  toBps,
  toBytes,
  toSeconds,
  transferableBytes,
  transferSeconds,
} from "./transfer";

describe("単位", () => {
  it("データの量", () => {
    expect(toBytes(1, "GB", 1000)).toBe(1e9);
    expect(toBytes(1, "GB", 1024)).toBe(1073741824);
    expect(toBytes(2, "B", 1000)).toBe(2);
  });

  it("速さと時間", () => {
    expect(toBps(100, "Mbps")).toBe(1e8);
    expect(toBps(1, "MB/s")).toBe(8e6);
    expect(toSeconds(2, "時間")).toBe(7200);
  });
});

describe("計算", () => {
  it("10GB を 100Mbps で送ると 800秒", () => {
    expect(transferSeconds(toBytes(10, "GB", 1000), toBps(100, "Mbps"))).toBe(800);
    // 実際の速さが 8割なら 1000秒
    expect(transferSeconds(toBytes(10, "GB", 1000), toBps(100, "Mbps"), 0.8)).toBeCloseTo(1000);
  });

  it("必要な速さと送れる量", () => {
    expect(requiredBps(toBytes(10, "GB", 1000), 800)).toBe(1e8);
    expect(transferableBytes(toBps(1, "Gbps"), 60)).toBe(7.5e9);
  });
});

describe("表示", () => {
  it("時間", () => {
    expect(formatDuration(800)).toBe("13分20秒");
    expect(formatDuration(3600)).toBe("1時間");
    expect(formatDuration(90061)).toBe("1日1時間1分");
    expect(formatDuration(1.25)).toBe("1.25秒");
    expect(formatDuration(0.0001)).toBe("1ミリ秒未満");
    expect(formatDuration(86400 * 730)).toBe("約2年");
  });

  it("量と速さ", () => {
    expect(formatBytes(7.5e9, 1000)).toBe("7.5 GB");
    expect(formatBytes(1536, 1024)).toBe("1.5 KB");
    expect(formatBytes(512, 1000)).toBe("512 B");
    expect(formatBps(1e8)).toBe("100 Mbps");
    expect(formatBps(1.25e9)).toBe("1.25 Gbps");
  });

  it("入力の読み取り", () => {
    expect(parsePositive("1.5")).toBe(1.5);
    expect(parsePositive("１,０００")).toBe(1000);
    expect(parsePositive(".5")).toBe(0.5);
    expect(parsePositive("0")).toBeNull();
    expect(parsePositive("-1")).toBeNull();
    expect(parsePositive("abc")).toBeNull();
    expect(parsePositive("")).toBeNull();
  });
});
