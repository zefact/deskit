/**
 * サブネット計算 (IPv4)。
 *
 * IP アドレスとプレフィックス長 (192.168.82.32 と /28 など) から、使えるアドレスの範囲・数・マスクを出す。
 * 「全体のどこにあたるか」を図で見せ、範囲に入るかの確認や、さらに細かく分けたときの一覧も出す
 */

import { type CSSProperties, useMemo, useState } from "react";
import { Card, Notice, Opt, OptBar, Select, TextInput, ValueRow } from "../components/ui";
import {
  ADDRESS_BLOCKS,
  type AddressBlock,
  addressKind,
  awsSubnet,
  findBlock,
  calcSubnet,
  contains,
  formatIpv4,
  parseCidr,
  parseIpv4,
  prefixToMask,
  type Subnet,
  splitSubnet,
  toBinary,
  AWS_MAX_PREFIX,
  AWS_MIN_PREFIX,
} from "../lib/subnet";
import { errorMessage, fmtNum, SampleButton } from "./common";

const SAMPLE = { address: "192.168.82.32", prefix: 28 };

const cidr = (n: Subnet) => `${formatIpv4(n.network)}/${n.prefix}`;

/**
 * アドレス欄を読む。ふつうはアドレスだけを入れ、プレフィックス長は選択で決める。
 * 192.168.1.0/24 や 192.168.1.0 255.255.255.0 を貼り付けたときは、その長さを使う (split: true)
 */
function readInput(text: string, prefix: number): { net: Subnet; split: boolean } | { error: string } {
  const s = text.normalize("NFKC").trim();
  if (s === "") return { error: "IP アドレスを入力してください (例: 192.168.1.0)" };
  const address = parseIpv4(s);
  if (address !== null) return { net: calcSubnet(address, prefix), split: false };
  if (!/[/\s]/.test(s)) return { error: `「${s}」は IPv4 アドレスとして読めません (0〜255 の数を4つ、. で区切ります)` };
  try {
    const r = parseCidr(s);
    return { net: calcSubnet(r.address, r.prefix), split: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export default function SubnetCalculator() {
  const [text, setText] = useState(SAMPLE.address);
  const [prefix, setPrefix] = useState(SAMPLE.prefix);

  const parsed = useMemo(() => readInput(text, prefix), [text, prefix]);
  const net = "net" in parsed ? parsed.net : null;

  // /24 などつきで入れたときは、アドレスとプレフィックス長に分けて入れ直す
  const separate = () => {
    if ("net" in parsed && parsed.split) {
      setText(formatIpv4(parsed.net.address));
      setPrefix(parsed.net.prefix);
    }
  };

  return (
    <>
      <OptBar>
        <Opt label="IP アドレス">
          <TextInput value={text} onChange={setText} onBlur={separate} placeholder="192.168.1.0" className="sn-input" label="IP アドレス" />
        </Opt>
        <Opt label="プレフィックス長">
          <Select
            value={String(net?.prefix ?? prefix)}
            onChange={(v) => {
              separate();
              setPrefix(Number(v));
            }}
            options={Array.from({ length: 33 }, (_, p) => ({
              value: String(p),
              label: `/${p}  (${formatIpv4(prefixToMask(p))})`,
            }))}
          />
        </Opt>
        <SampleButton
          onClick={() => {
            setText(SAMPLE.address);
            setPrefix(SAMPLE.prefix);
          }}
        />
      </OptBar>

      {"error" in parsed && <Notice kind="error">{parsed.error}</Notice>}
      {net && (
        <Result
          net={net}
          onPrefix={(p) => {
            separate();
            setPrefix(p);
          }}
        />
      )}
    </>
  );
}

function Result({ net, onPrefix }: { net: Subnet; onPrefix: (prefix: number) => void }) {
  const kind = addressKind(net.network);
  const single = net.prefix === 32;
  return (
    <>
      <MaskDiagram net={net} onPrefix={onPrefix} />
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
        <AwsCard net={net} />
        <BinaryCard net={net} />
        <ContainsCard net={net} />
        {net.prefix < 32 && <SplitCard net={net} />}
        <IpGuideCard net={net} />
      </div>
    </>
  );
}

/**
 * プレフィックス長で、32ビットのうちどこまでがマスクされるか (ネットワーク部) の図。
 * ビットを押すと、そこまでをネットワーク部にする
 */
function MaskDiagram({ net, onPrefix }: { net: Subnet; onPrefix: (prefix: number) => void }) {
  const bits = toBinary(net.address).replaceAll(".", "");
  const octets = formatIpv4(net.address).split(".");
  const maskOctets = formatIpv4(net.mask).split(".");
  const hostBits = 32 - net.prefix;
  // 8ビットごとに細い列をはさんで間をあける。ビット i の列は i + (前にある区切りの数) + 1
  // 1列目は行の名前
  const colOf = (i: number) => i + Math.floor(i / 8) + 2;
  const col = (i: number) => ({ gridColumn: `${colOf(i)}` });
  /** ビット from から to の手前までにかかる */
  const span = (from: number, to: number) => ({ gridColumn: `${colOf(from)} / ${colOf(to - 1) + 1}` });
  return (
    <Card
      className="sn-mask-card"
      title={
        <>
          マスクの図 <span className="wk-card-sub">/{net.prefix} は、32ビットのうち先頭の {net.prefix}ビットをマスクします</span>
        </>
      }
    >
      <div className="sn-mask">
        {octets.map((o, k) => (
          <div key={`a${k}`} className="sn-mask-octet mono" style={{ ...span(k * 8, k * 8 + 8), gridRow: 1 }}>
            {o}
          </div>
        ))}
        <span className="sn-mask-row" style={{ gridRow: 2 }}>
          アドレス
        </span>
        <span className="sn-mask-row" style={{ gridRow: 3 }}>
          マスク
        </span>
        {[...bits].map((b, i) => (
          <button
            key={`b${i}`}
            type="button"
            className={`sn-mask-bit mono ${i < net.prefix ? "is-net" : "is-host"}`}
            style={{ ...col(i), gridRow: 2 }}
            title={`/${i + 1} にする`}
            onClick={() => onPrefix(i + 1)}
          >
            {b}
          </button>
        ))}
        {Array.from({ length: 32 }, (_, i) => (
          <span key={`k${i}`} className={`sn-mask-bit sn-mask-mbit mono ${i < net.prefix ? "is-net" : "is-host"}`} style={{ ...col(i), gridRow: 3 }}>
            {i < net.prefix ? 1 : 0}
          </span>
        ))}
        {net.prefix > 0 && (
          <div className="sn-mask-label is-net" style={{ ...span(0, net.prefix), gridRow: 4 }}>
            <span>{net.prefix >= 6 ? `ネットワーク部 ${net.prefix}ビット` : "ネット"}</span>
          </div>
        )}
        {hostBits > 0 && (
          <div className="sn-mask-label is-host" style={{ ...span(net.prefix, 32), gridRow: 4 }}>
            <span>{hostBits >= 6 ? `ホスト部 ${hostBits}ビット` : "ホスト"}</span>
          </div>
        )}
        {maskOctets.map((m, k) => (
          <div
            key={`m${k}`}
            className={`sn-mask-octet sn-mask-value mono ${m === "255" ? "is-full" : m === "0" ? "is-zero" : "is-part"}`}
            style={{ ...span(k * 8, k * 8 + 8), gridRow: 5 }}
          >
            {m}
          </div>
        ))}
      </div>
      <div className="sn-map-foot faint">
        マスクが 1 のところ (先頭 {net.prefix}ビット) がマスクされる部分です。
        <span className="sn-net">■</span> ネットワーク部は、範囲の中のどのアドレスでも同じです。
        {hostBits > 0 && (
          <>
            <span className="sn-host">■</span> 残りの {hostBits}ビット (ホスト部) が自由に変わる部分で、2の{hostBits}乗 = {fmtNum(net.total)}通りになります。
          </>
        )}
        ビットを押すと、そこまでをネットワーク部にできます。
      </div>
    </Card>
  );
}

/**
 * 少し大きい範囲を同じ大きさで区切ったとき、どれにあたるかの図。
 * 例: /28 なら、それを含む /24 を16に区切ったうちのどれか
 */
function PositionMap({ net }: { net: Subnet }) {
  if (net.prefix === 0) return null;
  const parent = calcSubnet(net.network, Math.max(0, net.prefix - 4));
  const { list, count } = splitSubnet(parent, net.prefix, 16);
  const index = list.findIndex((s) => s.network === net.network);
  // マスには、大きい範囲の中で変わる部分だけを出す。
  // /24 の中なら4つ目 (.32)、/22 の中なら3つ目から (.82.64)。同じ数が並んで見分けられなくならないように
  const from = parent.prefix >= 24 ? 3 : parent.prefix >= 16 ? 2 : parent.prefix >= 8 ? 1 : 0;
  const label = (n: number) => (from > 0 ? "." : "") + formatIpv4(n).split(".").slice(from).join(".");
  const range = (s: Subnet) => `${formatIpv4(s.network)} 〜 ${formatIpv4(s.broadcast)}`;
  return (
    <Card
      className="sn-map-card"
      title={
        <>
          全体の中での位置 <span className="wk-card-sub">{count}個のうち {index + 1}番目</span>
        </>
      }
    >
      <div className="sn-map-lead">
        この範囲を含む少し大きい範囲 <span className="mono">{cidr(parent)}</span> ({range(parent)}) を /{net.prefix} (アドレス {fmtNum(net.total)}
        個ずつ) で{count}個に区切ると、<b>{index + 1}番目</b>がこの範囲 ({range(net)}) です。
      </div>
      <div
        className="sn-map"
        // 広いときは1列に16マス、狭いときは8マスずつ折り返す
        style={{ "--cols": Math.min(count, 16), "--cols-narrow": Math.min(count, 8) } as CSSProperties}
      >
        {list.map((s) => (
          <div key={s.network} className={`sn-cell ${s.network === net.network ? "is-on" : ""}`} title={`${cidr(s)}  (${range(s)})`}>
            <span className="mono">{label(s.network)}</span>
          </div>
        ))}
      </div>
      <div className="sn-map-foot faint">
        マスの数字は、それぞれの範囲の先頭のアドレスです
        {from > 0 && ` (「${label(net.network)}」は ${formatIpv4(net.network)} のこと)`}。マスにマウスを乗せると、その範囲が出ます。
      </div>
    </Card>
  );
}

const DOCKER_DEFAULT = calcSubnet(parseIpv4("172.17.0.0") ?? 0, 16);

/** AWS の VPC のサブネットとして使うときの説明 */
function AwsCard({ net }: { net: Subnet }) {
  const aws = awsSubnet(net);
  const kind = addressKind(net.network);
  const overlapsDocker = contains(DOCKER_DEFAULT, net.network) || contains(net, DOCKER_DEFAULT.network);
  return (
    <Card
      className="wk-span"
      title={
        <>
          AWS で使う場合 <span className="wk-card-sub">VPC のサブネットでは、5個のアドレスを AWS が予約します</span>
        </>
      }
    >
      {aws.sizeOk ? (
        <>
          <ValueRow
            label="機器に使える数"
            hint="EC2 などに割り当てられる数"
            value={`${fmtNum(aws.usable)}個 (ふつうより3個少ない)`}
            copy={String(aws.usable)}
            mono={false}
          />
          <ValueRow label="機器に使えるアドレス" value={`${formatIpv4(aws.firstUsable)} 〜 ${formatIpv4(aws.lastUsable)}`} />
          <div className="sn-aws-wrap">
            <table className="wk-table sn-aws-table">
              <thead>
                <tr>
                  <th>予約されるアドレス</th>
                  <th>使いみち</th>
                </tr>
              </thead>
              <tbody>
                {aws.reserved.map((r) => (
                  <tr key={r.address}>
                    <td className="mono">{formatIpv4(r.address)}</td>
                    <td>{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="sn-aws-note">
          AWS の VPC とサブネットに使える大きさは /{AWS_MIN_PREFIX} 〜 /{AWS_MAX_PREFIX} です。/{net.prefix} は
          {net.prefix < AWS_MIN_PREFIX ? "大きすぎる" : "小さすぎる"}ため、そのままでは使えません。
        </div>
      )}
      <ul className="sn-aws-tips">
        {kind.global && (
          <li>これはインターネットで使われるアドレスです。VPC には、ふつうプライベートのアドレス (10.0.0.0/8・172.16.0.0/12・192.168.0.0/16) を使います。</li>
        )}
        {overlapsDocker && <li>172.17.0.0/16 は Docker などがはじめから使う範囲なので、VPC では避けるのが無難です。</li>}
        <li>目安: VPC を /16 にして /24 ずつ分けると、サブネットを256個作れ、それぞれ251台まで使えます。</li>
        <li>VPC の DNS サーバーは、VPC 全体の先頭 + 2 のアドレスです (VPC が 10.0.0.0/16 なら 10.0.0.2)。</li>
        <li>VPC の中のサブネットどうしや、つなぐ先 (別の VPC・社内のネットワーク) と範囲が重ならないようにします。</li>
      </ul>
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

/** IP アドレスの基本と、ローカルで使える範囲・特別な用途の範囲の一覧 */
function IpGuideCard({ net }: { net: Subnet }) {
  const now = findBlock(net.network);
  const row = (b: AddressBlock) => {
    const { address, prefix } = parseCidr(b.cidr);
    return { b, n: calcSubnet(address, prefix), on: b === now };
  };
  const privates = ADDRESS_BLOCKS.filter((b) => b.private).map(row);
  const specials = ADDRESS_BLOCKS.filter((b) => !b.private).map(row);
  const nowMark = <span className="sn-guide-now">いまのアドレス</span>;
  return (
    <Card
      className="wk-span sn-guide"
      title={
        <>
          IPアドレスの基本 <span className="wk-card-sub">ローカル (社内・家庭) で使える範囲と、特別な用途の範囲</span>
        </>
      }
    >
      <ul className="tr-notes">
        <li>
          IPv4 アドレスは、0〜255 の数を4つ「.」で区切ったもの (全部で32ビット) で、ネットワークの中の住所にあたります。全部で約43億個しかありません。
        </li>
        <li>
          そこで社内や家庭では、<b>プライベートアドレス</b>を使います。どの会社・家庭でも同じアドレスを使ってよく、インターネットに出るときは、ルーターが
          <b>グローバルアドレス</b> (インターネット全体で重ならないアドレス) に置き換えます (NAT)。
        </li>
        <li>プライベートアドレスはインターネットから直接は届かないので、外から使うには VPN やポートの転送などが必要です。</li>
      </ul>

      <h4 className="sn-guide-h">ローカル (社内・家庭) で自由に使える範囲</h4>
      <div className="sn-aws-wrap">
        <table className="wk-table sn-guide-table">
          <thead>
            <tr>
              <th>範囲</th>
              <th className="num">アドレスの数</th>
              <th>よく使われる場面</th>
            </tr>
          </thead>
          <tbody>
            {privates.map(({ b, n, on }) => (
              <tr key={b.cidr} className={on ? "is-now" : ""}>
                <td>
                  <div className="mono sn-guide-cidr">{b.cidr}</div>
                  <div className="mono faint sn-guide-range">
                    {formatIpv4(n.network)} 〜 {formatIpv4(n.broadcast)}
                  </div>
                </td>
                <td className="num">{fmtNum(n.total)}</td>
                <td>
                  {b.use}
                  {on && nowMark}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="tr-notes">
        <li>
          社内のネットワークと、VPN でつなぐ先 (自宅・別の拠点・AWS の VPC など) が同じ範囲だと、うまくつながりません。家庭のルーターでよく使われる
          192.168.0.x・192.168.1.x は社内では避け、10.x の中から、ほかと重ならない範囲を選ぶと安全です。
        </li>
      </ul>

      <h4 className="sn-guide-h">特別な用途の範囲</h4>
      <div className="sn-aws-wrap">
        <table className="wk-table sn-guide-table">
          <thead>
            <tr>
              <th>範囲</th>
              <th>種類と説明</th>
            </tr>
          </thead>
          <tbody>
            {specials.map(({ b, n, on }) => (
              <tr key={b.cidr} className={on ? "is-now" : ""}>
                <td>
                  <div className="mono sn-guide-cidr">{b.cidr}</div>
                  {n.total > 1 && (
                    <div className="mono faint sn-guide-range">
                      {formatIpv4(n.network)} 〜 {formatIpv4(n.broadcast)}
                    </div>
                  )}
                </td>
                <td>
                  <div className="sn-guide-label">
                    {b.label}
                    {on && nowMark}
                  </div>
                  <div className="sn-guide-use">{b.use}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="sn-map-foot faint">
        {now
          ? `いまのアドレス (${formatIpv4(net.network)}) は ${now.cidr} の範囲に入ります。`
          : `いまのアドレス (${formatIpv4(net.network)}) はどれにも当てはまらないので、インターネットで使われるグローバルアドレスです。`}
      </div>
    </Card>
  );
}

/** さらに細かく分けたときの一覧 */
function SplitCard({ net }: { net: Subnet }) {
  const [to, setTo] = useState(String(Math.min(32, net.prefix + 2)));
  const target = Math.max(net.prefix + 1, Math.min(32, Number(to)));
  const { list, count } = splitSubnet(net, target, 256);
  // AWS のサブネットに使える大きさのときは、AWS で使える数も並べる
  const awsCol = target >= AWS_MIN_PREFIX && target <= AWS_MAX_PREFIX;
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
              {awsCol && <th className="num">AWS で使える数</th>}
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
                {awsCol && <td className="num">{fmtNum(s.total - 5)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
