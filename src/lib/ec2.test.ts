import { describe, expect, it } from "vitest";
import type { Ec2Instance } from "./accountTypes";
import {
  type Ec2Target,
  filterInstances,
  isInstanceId,
  isTargets,
  isThrottled,
  moveTargets,
  normalizeMfaCode,
  rememberTarget,
  removeTarget,
  renameTarget,
} from "./ec2";

describe("EC2 への接続", () => {
  it("インスタンスID", () => {
    expect(isInstanceId(" i-0123456789abcdef0 ")).toBe(true);
    expect(isInstanceId("i-12345678")).toBe(true);
    expect(isInstanceId("mi-0123456789abcdef0")).toBe(true);
    for (const s of ["", "i-", "web-01", "i-12345678; ls", "i-0123456789ABCDEF0"]) expect(isInstanceId(s)).toBe(false);
  });

  it("MFA のコード", () => {
    expect(normalizeMfaCode("123 456")).toBe("123456");
    expect(normalizeMfaCode("０１２３４５")).toBe("012345");
    expect(normalizeMfaCode("12ab34567890")).toBe("123456");
  });

  it("接続先の保存", () => {
    const t = (id: string, name = "", profile = "dev", region = "ap-northeast-1"): Ec2Target => ({ profile, region, id, name });
    let list = rememberTarget([], t("i-1"));
    list = rememberTarget(list, t("i-2", "web"));
    expect(list.map((x) => x.id)).toEqual(["i-2", "i-1"]);
    // 付けた名前は、次につないだときに一覧の名前などで上書きしない。なければ入れる
    list = renameTarget(list, t("i-2"), " 本番web ");
    list = rememberTarget(list, t("i-1", "batch"));
    list = rememberTarget(list, t("i-2", "web"));
    expect(list).toEqual([t("i-2", "本番web"), t("i-1", "batch")]);
    // リージョンやプロファイルが違えば別のもの
    list = rememberTarget(list, t("i-2", "", "prod"));
    expect(list).toHaveLength(3);
    expect(moveTargets(list, "dev", "dev2").map((x) => x.profile)).toEqual(["prod", "dev2", "dev2"]);
    expect(moveTargets(list, "dev", null)).toEqual([t("i-2", "", "prod")]);
    expect(removeTarget(list, t("i-1")).map((x) => x.id)).toEqual(["i-2", "i-2"]);
    expect(isTargets(list)).toBe(true);
    expect(isTargets([{ id: "i-1" }]) || isTargets([null]) || isTargets({})).toBe(false);
  });

  it("回数制限のエラー", () => {
    expect(isThrottled("An error occurred (ThrottlingException) when calling the DescribeInstanceInformation operation (reached max retries: 2): Rate exceeded")).toBe(true);
    expect(isThrottled("An error occurred (RequestLimitExceeded) when calling the DescribeInstances operation")).toBe(true);
    expect(isThrottled("An error occurred (AccessDeniedException) when calling")).toBe(false);
    expect(isThrottled(null)).toBe(false);
  });

  it("絞り込み", () => {
    const make = (id: string, name: string | null, ip: string): Ec2Instance => ({ id, name, ip, instanceType: "t3.micro", os: "Linux/UNIX", status: "online" });
    const list = [make("i-1", "Web-01", "10.0.1.1"), make("i-2", "batch", "10.0.1.2"), make("i-3", null, "10.0.2.3")];
    const ids = (q: string) => filterInstances(list, q).map((i) => i.id);
    expect(ids("")).toEqual(["i-1", "i-2", "i-3"]);
    expect(ids("ｗｅｂ")).toEqual(["i-1"]);
    expect(ids("10.0.1 batch")).toEqual(["i-2"]);
    expect(ids("none")).toEqual([]);
  });
});
