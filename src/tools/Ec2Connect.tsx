/**
 * EC2 に SSM (Session Manager) で接続する画面。
 *
 * 接続先を選ぶとターミナルが開き、そこで aws ssm start-session が動く。
 * - ふだんは、保存した接続先を選ぶか、IDを入れてつなぐ。つないだIDは自動で保存する
 * - EC2 の一覧は、ボタンを押したときだけ取得する (台数が多いと時間がかかり、回数の制限にも当たるため)
 * - MFA が要るプロファイルでは6桁のコードを、SSO ではブラウザでのログインを先に求める
 */

import { Check, ExternalLink, List, LoaderCircle, LogIn, Pencil, RefreshCw, SquareTerminal, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Modal } from "../components/Modal";
import { Button, CopyButton, IconButton, Notice, Opt, Select, TextInput } from "../components/ui";
import type { AwsProfile, Ec2Instance, Ec2List, Ec2Status } from "../lib/accountTypes";
import { regionName, REGIONS } from "../lib/awsRegions";
import {
  type Ec2Target,
  filterInstances,
  isInstanceId,
  isThrottled,
  normalizeMfaCode,
  rememberTarget,
  removeTarget,
  renameTarget,
} from "../lib/ec2";
import { SSM_PLUGIN_URL } from "../links";
import { isMac } from "../platform";
import { ec2TargetsStore, useStore } from "../store";
import { call, openExternal } from "../tauriApi";
import { errorMessage } from "./common";
import { TerminalSelect, useTerminal } from "./TerminalSelect";

const BREW_PLUGIN = "brew install --cask session-manager-plugin";

const STATUS: Record<Ec2Status, { label: string; tip: string }> = {
  online: { label: "つなげる", tip: "SSM でつなげます" },
  offline: { label: "SSM 応答なし", tip: "SSM に登録されていますが、応答がありません。SSM エージェントの動きや、通信の設定を確かめてください" },
  unmanaged: { label: "SSM 未登録", tip: "SSM に登録されていません。SSM エージェントと、EC2 に付けた IAM ロール (AmazonSSMManagedInstanceCore) が必要です" },
  stopped: { label: "停止中", tip: "起動していません" },
  unknown: { label: "状態不明", tip: "SSM の状態を調べられませんでした。接続は試せます" },
};
const canConnect = (s: Ec2Status) => s === "online" || s === "unknown";

const timeText = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function Ec2Connect({
  profile,
  onClose,
  onSaved,
}: {
  profile: AwsProfile;
  onClose: () => void;
  /** プロファイルに MFAデバイスを保存したとき */
  onSaved: () => void;
}) {
  const [region, setRegion] = useState(profile.region ?? "ap-northeast-1");
  // 開いたときは状態だけ (instances は空)。一覧を取得すると、その結果に置き換わる
  const [list, setList] = useState<Ec2List | null>(null);
  // none: 取得していない / loading: 取得中 / done: 取得した
  const [fetched, setFetched] = useState<"none" | "loading" | "done">("none");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [direct, setDirect] = useState("");
  const [directName, setDirectName] = useState("");
  const [opening, setOpening] = useState(false);
  // MFAデバイスを設定していないプロファイルで、MFA の認証を始めた
  const [setup, setSetup] = useState(false);
  const targets = useStore(ec2TargetsStore).filter((t) => t.profile === profile.name);
  // リージョンを続けて変えたときなどに、前の応答で上書きしないための番号
  const request = useRef(0);

  const load = async (withInstances: boolean) => {
    const id = ++request.current;
    setFetched(withInstances ? "loading" : "none");
    setError(null);
    try {
      const next = withInstances
        ? await call<Ec2List>("aws_ec2_list", { profile: profile.name, region })
        : await call<Ec2List>("aws_ec2_status", { profile: profile.name });
      if (id !== request.current) return;
      setList(next);
      if (withInstances) setFetched("done");
    } catch (e) {
      if (id !== request.current) return;
      setError(errorMessage(e));
      setFetched("none");
    }
  };

  useEffect(() => {
    const latest = request;
    load(false);
    return () => {
      latest.current++;
    };
    // 開いたときに一度だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeRegion = (next: string) => {
    request.current++;
    setRegion(next);
    // 前のリージョンの一覧は消す
    setFetched("none");
    setFilter("");
    setList((l) => l && { ...l, instances: [], ec2Error: null, ssmError: null, maybeMfa: false });
  };

  const terminals = list?.terminals ?? [];
  const terminal = useTerminal(terminals);
  const ready = !!list?.plugin && !!terminal && !opening;

  const connect = async (t: Ec2Target) => {
    setOpening(true);
    setError(null);
    setDone(null);
    try {
      const r = await call<"ok" | "mfa" | "sso">("aws_ec2_connect", {
        profile: t.profile,
        region: t.region,
        instanceId: t.id,
        name: t.name || null,
        terminal,
      });
      if (r === "ok") {
        ec2TargetsStore.set((all) => rememberTarget(all, t));
        setDone(`ターミナルを開きました: ${t.name || t.id}`);
        return true;
      }
      setError(
        r === "mfa"
          ? "MFA の認証の期限が切れました。コードを入力してから、もう一度「接続」を押してください"
          : "SSO のログインが必要です。ログインしてから、もう一度「接続」を押してください",
      );
      setList((l) => l && { ...l, auth: r, expiresAt: null });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setOpening(false);
    }
    return false;
  };

  const target = (id: string, name: string | null): Ec2Target => ({ profile: profile.name, region, id, name: name ?? "" });
  const connectDirect = async () => {
    if (!ready || !isInstanceId(direct)) return;
    if (await connect(target(direct.trim(), directName.trim()))) {
      setDirect("");
      setDirectName("");
    }
  };

  const regions = REGIONS.some(([id]) => id === region) ? REGIONS : [[region, ""] as [string, string], ...REGIONS];
  const shown = filterInstances(list?.instances ?? [], filter);
  const bothFailed = !!list?.ec2Error && !!list.ssmError;
  // 「MFA なしの操作はすべて禁止」という設定のアカウントでは、権限の不足ではなく explicit deny (明示的な拒否) になる
  const needsMfa = !!list?.maybeMfa && /explicit deny/.test(`${list.ec2Error} ${list.ssmError}`);

  return (
    <Modal title={`EC2に接続 (${profile.name})`} wide onClose={onClose}>
      <div className="ec2-bar">
        <Opt label="リージョン">
          <Select
            value={region}
            onChange={changeRegion}
            options={regions.map(([id, label]) => ({ value: id, label: label ? `${label} (${id})` : id }))}
          />
        </Opt>
        <TerminalSelect terminals={terminals} />
        {list?.expiresAt && <span className="faint">MFA の認証: {timeText(list.expiresAt)} まで有効</span>}
        {!needsMfa && !setup && list?.auth === "ok" && list.canAddMfa && (
          <button type="button" className="link-btn" onClick={() => setSetup(true)}>
            MFA で認証する
          </button>
        )}
      </div>

      {list && !list.plugin && <PluginMissing />}
      {list && terminals.length === 0 && <Notice kind="warn">このOSでは、ターミナルを開いての接続には対応していません</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {done && <Notice kind="ok">{done}</Notice>}

      {needsMfa && (
        <Notice kind="info">このアカウントは、MFA で認証しないと操作できないようです。コードを入れると、EC2 の一覧が出ます</Notice>
      )}

      {list?.auth === "mfa" || needsMfa || setup ? (
        <MfaForm
          profile={profile.name}
          serial={list?.mfaSerial ?? null}
          onDone={() => {
            if (!list?.mfaSerial) onSaved();
            setSetup(false);
            // 一覧の途中で求められたのなら、一覧も取得し直す
            load(fetched === "done");
          }}
        />
      ) : list?.auth === "sso" ? (
        <SsoLogin profile={profile.name} onDone={() => load(fetched === "done")} />
      ) : list ? (
        <>
          {targets.length > 0 && (
            <section className="ec2-section">
              <h3>保存した接続先</h3>
              <div className="ec2-list">
                {targets.map((t) => (
                  <TargetRow key={`${t.region}/${t.id}`} target={t} disabled={!ready} onConnect={() => connect(t)} />
                ))}
              </div>
            </section>
          )}

          <section className="ec2-section">
            <h3>IDを入れてつなぐ</h3>
            <form
              className="ec2-direct"
              onSubmit={(e) => {
                e.preventDefault();
                connectDirect();
              }}
            >
              <TextInput value={direct} onChange={setDirect} placeholder="i-0123456789abcdef0" label="インスタンスID" />
              <TextInput value={directName} onChange={setDirectName} placeholder="名前 (任意)" mono={false} label="名前" />
              <button type="submit" className="btn btn-primary" disabled={!ready || !isInstanceId(direct)}>
                <SquareTerminal size={15} strokeWidth={2} />
                接続
              </button>
            </form>
            <span className="faint ec2-note">つないだIDは、このプロファイルの接続先として保存します</span>
          </section>

          <section className="ec2-section">
            <h3>
              EC2 の一覧から選ぶ
              {fetched === "done" && <IconButton icon={RefreshCw} label="読み直す" onClick={() => load(true)} />}
            </h3>
            {fetched === "none" ? (
              <div>
                <Button icon={List} onClick={() => load(true)}>
                  一覧を取得
                </Button>
              </div>
            ) : fetched === "loading" ? (
              <div className="ec2-list">
                <div className="ec2-empty">
                  <LoaderCircle size={14} className="spin" />
                  {regionName(region) ?? region}の EC2 を調べています…
                </div>
              </div>
            ) : bothFailed ? (
              <Notice kind="error">
                <div>
                  EC2 の一覧を読めませんでした。
                  {isThrottled(list.ec2Error)
                    ? "AWS への問い合わせが多すぎて、一時的に断られました。1分ほど待って「読み直す」を押してください。"
                    : "一覧には ec2:DescribeInstances と ssm:DescribeInstanceInformation の権限が必要です。"}
                  {list.maybeMfa && (
                    <>
                      {" "}
                      操作に MFA が必要なアカウントかもしれません。{" "}
                      <button type="button" className="link-btn" onClick={() => setSetup(true)}>
                        MFA で認証する
                      </button>
                    </>
                  )}
                  <div className="ec2-detail mono">{list.ec2Error}</div>
                </div>
              </Notice>
            ) : (
              <>
                {(list.ec2Error || list.ssmError) && (
                  <Notice kind="warn">
                    <div>
                      {list.ec2Error
                        ? "EC2 の一覧を読めないため、SSM に登録されているものだけを出しています"
                        : "SSM の状態を調べられないため、つなげるかどうかは分かりません。接続は試せます"}
                      {isThrottled(list.ec2Error ?? list.ssmError) &&
                        "。AWS への問い合わせが多すぎて、一時的に断られました。1分ほど待って「読み直す」を押してください"}
                      <div className="ec2-detail mono">{list.ec2Error ?? list.ssmError}</div>
                    </div>
                  </Notice>
                )}
                {list.instances.length > 5 && (
                  <TextInput value={filter} onChange={setFilter} placeholder="名前・ID・IPアドレスで絞り込む" mono={false} label="絞り込む" />
                )}
                <div className="ec2-list">
                  {shown.map((i) => (
                    <InstanceRow key={i.id} item={i} disabled={!ready} onConnect={() => connect(target(i.id, i.name))} />
                  ))}
                  {shown.length === 0 && (
                    <div className="ec2-empty">
                      {list.instances.length === 0 ? `${regionName(region) ?? region}に EC2 はありません` : "当てはまる EC2 はありません"}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </>
      ) : null}
    </Modal>
  );
}

/** 保存した接続先。名前はその場で直せる */
function TargetRow({ target, disabled, onConnect }: { target: Ec2Target; disabled: boolean; onConnect: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const save = () => {
    if (name !== null) ec2TargetsStore.set((all) => renameTarget(all, target, name));
    setName(null);
  };
  return (
    <div className="ec2-row ec2-target">
      {name === null ? (
        <div>
          <div className="ec2-name">{target.name || <span className="faint">(名前なし)</span>}</div>
          <div className="faint mono aws-sub">{target.id}</div>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <TextInput value={name} onChange={setName} onBlur={save} placeholder="名前" mono={false} autoFocus label="接続先の名前" />
        </form>
      )}
      <span className="faint">{regionName(target.region) ?? target.region}</span>
      <div className="ec2-target-actions">
        <IconButton
          icon={name === null ? Pencil : Check}
          label={name === null ? "名前を変える" : "名前を保存"}
          onClick={() => (name === null ? setName(target.name) : save())}
        />
        <IconButton icon={Trash2} label="保存した接続先から消す" onClick={() => ec2TargetsStore.set((all) => removeTarget(all, target))} />
        <Button icon={SquareTerminal} variant="primary" disabled={disabled} onClick={onConnect}>
          接続
        </Button>
      </div>
    </div>
  );
}

function InstanceRow({ item, disabled, onConnect }: { item: Ec2Instance; disabled: boolean; onConnect: () => void }) {
  const s = STATUS[item.status];
  return (
    <div className="ec2-row">
      <div>
        <div className="ec2-name">{item.name ?? <span className="faint">(名前なし)</span>}</div>
        <div className="faint mono aws-sub">{item.id}</div>
      </div>
      <div>
        <div className="mono">{item.ip ?? "—"}</div>
        <div className="faint aws-sub">{[item.instanceType, item.os].filter(Boolean).join(" · ")}</div>
      </div>
      <span className={`ec2-status is-${item.status}`} title={s.tip}>
        {s.label}
      </span>
      <Button icon={SquareTerminal} variant={item.status === "online" ? "primary" : "default"} disabled={disabled || !canConnect(item.status)} onClick={onConnect}>
        接続
      </Button>
    </div>
  );
}

/**
 * MFA のコードの入力。
 * MFAデバイスをまだ設定していないとき (serial が null) は、AWS から読み取って、認証できたらプロファイルに保存する
 */
function MfaForm({ profile, serial, onDone }: { profile: string; serial: string | null; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState("");
  // null: 読み取り中
  const [devices, setDevices] = useState<string[] | null>(serial ? [] : null);
  const [deviceNote, setDeviceNote] = useState<string | null>(null);

  useEffect(() => {
    if (serial) return;
    let live = true;
    call<string[]>("aws_mfa_devices", { profile })
      .then((found) => {
        if (!live) return;
        setDevices(found);
        if (found.length > 0) setDevice(found[0]);
        else
          setDeviceNote(
            "コードを使う MFAデバイスが見つかりません。パスキーやセキュリティキーは使えないので、AWS コンソールの「セキュリティ認証情報」で認証アプリを追加してください",
          );
      })
      .catch((e) => {
        if (!live) return;
        setDevices([]);
        setDeviceNote(`自動で読み取れませんでした。AWS コンソールの「セキュリティ認証情報」にある ARN を入れてください (${errorMessage(e)})`);
      });
    return () => {
      live = false;
    };
  }, [profile, serial]);

  const ready = !busy && code.length === 6 && (!!serial || !!device.trim());
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await call("aws_mfa_login", { profile, code, serial: serial ? null : device.trim() });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setCode("");
      setBusy(false);
    }
  };

  return (
    <form
      className="ec2-auth"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <b>MFA のコードを入力してください</b>
      <p>
        認証アプリに出ている6桁の数字です。一度入れると、期限まで (またはアプリを終了するまで) 聞きません。
        {!serial && "使った MFAデバイスは、プロファイルに保存します。"}
      </p>
      {!serial && (
        <div className="ec2-device">
          <span className="faint">MFAデバイス</span>
          {devices === null ? (
            <span className="faint">
              <LoaderCircle size={13} className="spin" /> AWS から読み取っています…
            </span>
          ) : devices.length > 1 ? (
            <Select value={device} onChange={setDevice} options={devices.map((d) => ({ value: d, label: d }))} />
          ) : (
            <TextInput value={device} onChange={setDevice} placeholder="arn:aws:iam::123456789012:mfa/taro" label="MFAデバイス" />
          )}
          {deviceNote && <span className="faint">{deviceNote}</span>}
        </div>
      )}
      <div className="ec2-code">
        <input
          className="input mono"
          value={code}
          onChange={(e) => setCode(normalizeMfaCode(e.target.value))}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          aria-label="MFA のコード"
        />
        <button type="submit" className="btn btn-primary" disabled={!ready}>
          {busy ? "確認中…" : "続ける"}
        </button>
      </div>
      {serial && <span className="faint mono aws-sub">{serial}</span>}
      {error && <Notice kind="error">{error}</Notice>}
    </form>
  );
}

function SsoLogin({ profile, onDone }: { profile: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const login = async () => {
    setBusy(true);
    setError(null);
    try {
      await call("aws_sso_login", { profile });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <div className="ec2-auth">
      <b>SSO のログインが必要です</b>
      <p>ブラウザが開くので、そこでログインしてください。MFA もブラウザで聞かれます。終わると、接続先を選ぶ画面に戻ります。</p>
      <Button icon={busy ? LoaderCircle : LogIn} variant="primary" onClick={login} disabled={busy}>
        {busy ? "ブラウザでのログインを待っています…" : "ブラウザでログイン"}
      </Button>
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  );
}

function PluginMissing() {
  return (
    <Notice kind="warn">
      <div>
        接続には、AWS の Session Manager プラグインが必要です。入れたあとで「読み直す」を押してください。
        <div className="ec2-bar">
          {isMac && (
            <span>
              <span className="mono">{BREW_PLUGIN}</span> <CopyButton value={BREW_PLUGIN} label="コマンドをコピー" />
            </span>
          )}
          <Button icon={ExternalLink} onClick={() => openExternal(SSM_PLUGIN_URL)}>
            入れ方を見る
          </Button>
        </div>
      </div>
    </Notice>
  );
}
