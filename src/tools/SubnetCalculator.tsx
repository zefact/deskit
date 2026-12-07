/**
 * サブネット計算 (IPv4)。
 *
 * 192.168.82.32/28 のような書き方から、使えるアドレスの範囲・数・マスクを出す。
 * 「全体のどこにあたるか」を図で見せ、範囲に入るかの確認や、さらに細かく分けたときの一覧も出す
 */

import { type CSSProperties, useMemo, useState } from "react";
import { Card, Notice, Opt, OptBar, Select, TextInput, ValueRow } from "../components/ui";
import {
  addressKind,
  calcSubnet,
  contains,
  formatIpv4,
  parseCidr,
  parseIpv4,
  type Subnet,
  splitSubnet,
  toBinary,
} from "../lib/subnet";
import { errorMessage, fmtNum, SampleButton } from "./common";

const SAMPLE = "192.168.82.32/28";

const cidr = (n: Subnet) => `${formatIpv4(n.network)}/${n.prefix}`;

export default function SubnetCalculator() {
  const [input, setInput] = useState(SAMPLE);

  const parsed = useMemo(() => {
    try {
      const { address, prefix } = parseCidr(input);
      return { net: calcSubnet(address, prefix) };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [input]);

  const net = "net" in parsed ? parsed.net : null;

  return (
    <>
      <OptBar>
        <Opt label="アドレス / CIDR">
          <TextInput value={input} onChange={setInput} placeholder="192.168.1.0/24・10.0.0.5 255.255.255.0" className="sn-input" />
          <SampleButton onClick={() => setInput(SAMPLE)} />
        </Opt>
        {net && (
          <Opt label="プレフィックス長">
            <Select
              value={String(net.prefix)}
              onChange={(v) => setInput(`${formatIpv4(net.address)}/${v}`)}
              options={Array.from({ length: 33 }, (_, p) => ({
                value: String(p),
                label: `/${p}  (${formatIpv4(calcSubnet(0, p).mask)})`,
              }))}
            />
          </Opt>
        )}
      </OptBar>

      {"error" in parsed && <Notice kind="error">{parsed.error}</Notice>}
      {net && <Result net={net} />}
    </>
  );
}

function Result({ net }: { net: Subnet }) {
  const kind = addressKind(net.network);
  const single = net.prefix === 32;
  return (
    <>
      {net.address !== net.network && (
        <Notice>
          「{formatIpv4(net.address)}」は、ネットワーク {cidr(net)} の中のアドレスです。範囲はネットワークの先頭から数えます。
        </Notice>
      )}

      <div className="sn-summary">
        <div className="sn-summary-main mono">
          {formatIpv4(net.network)}
          {!single && (
            <>
              <span className="sn-tilde">〜</span>
              {formatIpv4(net.broadcast)}
            </>
          )}
        </div>
        <div className="sn-summary-sub">
          {single
            ? "このアドレス1つだけを表します"
            : `アドレスは全部で ${fmtNum(net.total)}個。そのうち機器に割り当てられるのは ${formatIpv4(net.firstHost)} 〜 ${formatIpv4(net.lastHost)} の ${fmtNum(net.usable)}個です`}
          {net.prefix <= 30 && "（先頭はネットワークアドレス、最後はブロードキャストアドレスとして使われるため、機器には割り当てません）"}
          {net.prefix === 31 && "（/31 は2台をつなぐ専用で、2つとも機器に割り当てられます）"}
        </div>
      </div>

      <PositionMap net={net} />

      <div className="ts-grid">
        <Card title="範囲">
          <ValueRow label="ネットワークアドレス" hint="範囲の先頭" value={formatIpv4(net.network)} />
          <ValueRow label="ブロードキャストアドレス" hint="範囲の最後" value={formatIpv4(net.broadcast)} />
          <ValueRow
            label="機器に使えるアドレス"
            value={net.firstHost === net.lastHost ? formatIpv4(net.firstHost) : `${formatIpv4(net.firstHost)} 〜 ${formatIpv4(net.lastHost)}`}
          />
          <ValueRow label="機器に使える数" value={`${fmtNum(net.usable)}個`} copy={String(net.usable)} mono={false} />
          <ValueRow label="アドレスの総数" value={`${fmtNum(net.total)}個`} copy={String(net.total)} mono={false} />
        </Card>
        <Card title="マスクと種類">
          <ValueRow label="CIDR 表記" value={cidr(net)} />
          <ValueRow label="サブネットマスク" value={formatIpv4(net.mask)} />
          <ValueRow label="ワイルドカードマスク" hint="ACL などで使う、マスクの裏返し" value={formatIpv4(net.wildcard)} />
          <ValueRow label="アドレスの種類" hint={kind.block || undefined} value={kind.label} mono={false} />
        </Card>
        <BinaryCard net={net} />
        <ContainsCard net={net} />
        {net.prefix < 32 && <SplitCard net={net} />}
      </div>
    </>
  );
}

/**
 * 少し大きい範囲を同じ大きさで分けたとき、どれにあたるかの図。
 * 例: /28 なら、それを含む /24 を16に分けたうちのどれか
 */
function PositionMap({ net }: { net: Subnet }) {
  if (net.prefix === 0) return null;
  const parent = calcSubnet(net.network, Math.max(0, net.prefix - 4));
  const { list, count } = splitSubnet(parent, net.prefix, 16);
  const index = list.findIndex((s) => s.network === net.network);
  // 区切りの位置 (4つ目のかたまりの数だけ、などで見やすく出す)
  const label = (s: Subnet) => {
    const parts = formatIpv4(s.network).split(".");
    const from = net.prefix > 24 ? 3 : net.prefix > 16 ? 2 : net.prefix > 8 ? 1 : 0;
    return (from > 0 ? "." : "") + parts.slice(from).join(".");
  };
  return (
    <Card
      className="sn-map-card"
      title={
        <>
          {cidr(parent)} を /{net.prefix} で{count}個に分けたうちの <b>{index + 1}番目</b>
        </>
      }
    >
      <div
        className="sn-map"
        // 広いときは1列に16マス、狭いときは8マスずつ折り返す
        style={{ "--cols": Math.min(count, 16), "--cols-narrow": Math.min(count, 8) } as CSSProperties}
      >
        {list.map((s) => (
          <div key={s.network} className={`sn-cell ${s.network === net.network ? "is-on" : ""}`} title={`${cidr(s)}  (${formatIpv4(s.network)} 〜 ${formatIpv4(s.broadcast)})`}>
            <span className="mono">{label(s)}</span>
          </div>
        ))}
      </div>
      <div className="sn-map-foot faint">
        1マスが /{net.prefix} (アドレス {fmtNum(net.total)}個) の範囲です。マスにマウスを乗せると、その範囲が出ます。
      </div>
    </Card>
  );
}

/** ネットワーク部とホスト部を色分けした2進数 */
function BinaryCard({ net }: { net: Subnet }) {
  const bits = (n: number) => {
    let i = 0;
    return [...toBinary(n)].map((c, k) => {
      if (c === ".") return <span key={k} className="sn-dot">.</span>;
      const cls = i++ < net.prefix ? "sn-net" : "sn-host";
      return (
        <span key={k} className={cls}>
          {c}
        </span>
      );
    });
  };
  const rows: [string, number][] = [
    ["アドレス", net.address],
    ["サブネットマスク", net.mask],
    ["ネットワーク", net.network],
    ["ブロードキャスト", net.broadcast],
  ];
  return (
    <Card
      className="wk-span"
      title={
        <>
          2進数 <span className="wk-card-sub">ネットワーク部 (先頭 {net.prefix}ビット) とホスト部 (残り {32 - net.prefix}ビット)</span>
        </>
      }
    >
      <div className="sn-binary">
        {rows.map(([label, n]) => (
          <div key={label} className="sn-binary-row">
            <span className="sn-binary-label">{label}</span>
            <span className="mono sn-bits">{bits(n)}</span>
            <span className="mono faint">{formatIpv4(n)}</span>
          </div>
        ))}
      </div>
      <div className="sn-map-foot faint">
        <span className="sn-net">■</span> ネットワーク部は、範囲の中のどのアドレスでも同じです。<span className="sn-host">■</span>{" "}
        ホスト部が全部0なのがネットワークアドレス、全部1なのがブロードキャストアドレスです。
      </div>
    </Card>
  );
}

/** このアドレスは範囲に入るか */
function ContainsCard({ net }: { net: Subnet }) {
  const [text, setText] = useState("");
  const address = parseIpv4(text);
  return (
    <Card title="範囲に入るか確かめる" className="wk-span">
      <div className="sn-contains">
        <TextInput value={text} onChange={setText} placeholder="192.168.82.40" className="sn-input" />
        {text.trim() === "" ? (
          <span className="faint">IP アドレスを入れると、{cidr(net)} の範囲に入るかを確かめます</span>
        ) : address === null ? (
          <span className="sn-ng">IPv4 アドレスとして読めません</span>
        ) : contains(net, address) ? (
          <span className="sn-ok">
            入っています
            {address === net.network && net.prefix <= 30 && " (ネットワークアドレスなので、機器には割り当てられません)"}
            {address === net.broadcast && net.prefix <= 30 && " (ブロードキャストアドレスなので、機器には割り当てられません)"}
          </span>
        ) : (
          <span className="sn-ng">
            入っていません (このアドレスは {cidr(calcSubnet(address, net.prefix))} の範囲です)
          </span>
        )}
      </div>
    </Card>
  );
}

/** さらに細かく分けたときの一覧 */
function SplitCard({ net }: { net: Subnet }) {
  const [to, setTo] = useState(String(Math.min(32, net.prefix + 2)));
  const target = Math.max(net.prefix + 1, Math.min(32, Number(to)));
  const { list, count } = splitSubnet(net, target, 256);
  return (
    <Card
      className="wk-span"
      title={
        <>
          さらに分ける <span className="wk-card-sub">{count > list.length ? `${fmtNum(count)}個のうち、先頭の${list.length}個` : `${count}個`}</span>
        </>
      }
      actions={
        <Select
          value={String(target)}
          onChange={setTo}
          options={Array.from({ length: 32 - net.prefix }, (_, i) => {
            const p = net.prefix + 1 + i;
            return { value: String(p), label: `/${p} で分ける (${fmtNum(2 ** (p - net.prefix))}個)` };
          })}
        />
      }
    >
      <div className="sn-split-wrap">
        <table className="wk-table">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>ネットワーク</th>
              <th>機器に使えるアドレス</th>
              <th>ブロードキャスト</th>
              <th className="num">使える数</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s, i) => (
              <tr key={s.network}>
                <td className="num faint">{i + 1}</td>
                <td className="mono">{cidr(s)}</td>
                <td className="mono">{s.firstHost === s.lastHost ? formatIpv4(s.firstHost) : `${formatIpv4(s.firstHost)} 〜 ${formatIpv4(s.lastHost)}`}</td>
                <td className="mono">{formatIpv4(s.broadcast)}</td>
                <td className="num">{fmtNum(s.usable)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
