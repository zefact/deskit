/**
 * 転送時間・帯域。
 *
 * データの量と回線の速さから、かかる時間を出す。
 * 逆に、時間から必要な速さや、送れる量も出せる。ビットとバイトの換算もここで見せる
 */

import { useState } from "react";
import { Card, Opt, OptBar, Segmented, Select, Switch, TextInput, ValueRow } from "../components/ui";
import {
  formatBps,
  formatBytes,
  formatDuration,
  parsePositive,
  requiredBps,
  SIZE_UNITS,
  type SizeBase,
  type SizeUnit,
  SPEED_UNITS,
  type SpeedUnit,
  TIME_UNITS,
  type TimeUnit,
  toBps,
  toBytes,
  toSeconds,
  transferableBytes,
  transferSeconds,
} from "../lib/transfer";
import { SampleButton } from "./common";

type Mode = "time" | "speed" | "size";

const SAMPLE = {
  size: "10",
  sizeUnit: "GB" as SizeUnit,
  speed: "100",
  speedUnit: "Mbps" as SpeedUnit,
  time: "10",
  timeUnit: "分" as TimeUnit,
};

/** よくある回線の速さ (表示の速さ) */
const COMMON_SPEEDS = [1e6, 10e6, 50e6, 100e6, 300e6, 1e9, 10e9];
/** よくある時間 (秒) */
const COMMON_TIMES: [string, number][] = [
  ["1秒", 1],
  ["1分", 60],
  ["10分", 600],
  ["1時間", 3600],
  ["8時間", 28800],
  ["1日", 86400],
];

const EFFICIENCY = [100, 90, 80, 70, 50, 30];

export default function TransferCalculator() {
  const [mode, setMode] = useState<Mode>("time");
  const [size, setSize] = useState(SAMPLE.size);
  const [sizeUnit, setSizeUnit] = useState(SAMPLE.sizeUnit);
  const [speed, setSpeed] = useState(SAMPLE.speed);
  const [speedUnit, setSpeedUnit] = useState(SAMPLE.speedUnit);
  const [time, setTime] = useState(SAMPLE.time);
  const [timeUnit, setTimeUnit] = useState(SAMPLE.timeUnit);
  const [eff, setEff] = useState("100");
  const [binary, setBinary] = useState(false);

  const base: SizeBase = binary ? 1024 : 1000;
  const efficiency = Number(eff) / 100;
  const sizeNum = parsePositive(size);
  const speedNum = parsePositive(speed);
  const timeNum = parsePositive(time);
  const bytes = sizeNum === null ? null : toBytes(sizeNum, sizeUnit, base);
  const seconds = timeNum === null ? null : toSeconds(timeNum, timeUnit);

  // 求めるもの以外の2つから計算する。回線の速さ (表示の速さ) はビット毎秒
  let bps: number | null = speedNum === null ? null : toBps(speedNum, speedUnit);
  let resultBytes = bytes;
  let resultSeconds = seconds;
  if (mode === "time") resultSeconds = bytes !== null && bps !== null ? transferSeconds(bytes, bps, efficiency) : null;
  if (mode === "speed") bps = bytes !== null && seconds !== null ? requiredBps(bytes, seconds, efficiency) : null;
  if (mode === "size") resultBytes = bps !== null && seconds !== null ? transferableBytes(bps, seconds, efficiency) : null;

  const reset = () => {
    setSize(SAMPLE.size);
    setSizeUnit(SAMPLE.sizeUnit);
    setSpeed(SAMPLE.speed);
    setSpeedUnit(SAMPLE.speedUnit);
    setTime(SAMPLE.time);
    setTimeUnit(SAMPLE.timeUnit);
  };

  const sizeField = (
    <Field label="データの量" text={size} onText={setSize} unit={sizeUnit} units={SIZE_UNITS} onUnit={setSizeUnit} ok={sizeNum !== null} />
  );
  const speedField = (
    <Field label="回線の速さ" text={speed} onText={setSpeed} unit={speedUnit} units={SPEED_UNITS} onUnit={setSpeedUnit} ok={speedNum !== null} />
  );
  const timeField = (
    <Field label="時間" text={time} onText={setTime} unit={timeUnit} units={TIME_UNITS} onUnit={setTimeUnit} ok={timeNum !== null} />
  );

  const effNote = efficiency < 1 ? ` (実際の速さを表示の ${eff}% として計算)` : "";

  return (
    <>
      <OptBar>
        <Opt label="求めるもの">
          <Segmented<Mode>
            value={mode}
            onChange={setMode}
            options={[
              { value: "time", label: "かかる時間" },
              { value: "speed", label: "必要な速さ" },
              { value: "size", label: "送れる量" },
            ]}
          />
        </Opt>
        <Opt label="実際の速さ">
          <Select
            value={eff}
            onChange={setEff}
            options={EFFICIENCY.map((p) => ({ value: String(p), label: p === 100 ? "表示どおり (100%)" : `表示の ${p}%` }))}
          />
        </Opt>
        <Switch checked={binary} onChange={setBinary} label="1KB = 1,024 バイトで数える (Windows の表示)" />
        <SampleButton onClick={reset} />
      </OptBar>

      <OptBar>
        {mode !== "size" && sizeField}
        {mode !== "speed" && speedField}
        {mode !== "time" && timeField}
      </OptBar>

      {bps !== null && resultBytes !== null && resultSeconds !== null ? (
        <>
          <div className="sn-summary">
            <div className="sn-summary-main mono">
              {mode === "time" && formatDuration(resultSeconds)}
              {mode === "speed" && formatBps(bps)}
              {mode === "size" && formatBytes(resultBytes, base)}
            </div>
            <div className="sn-summary-sub">
              {mode === "time" && `${formatBytes(resultBytes, base)} を ${formatBps(bps)} の回線で送ると、およそ ${formatDuration(resultSeconds)} かかります${effNote}`}
              {mode === "speed" &&
                `${formatBytes(resultBytes, base)} を ${formatDuration(resultSeconds)} で送るには、${formatBps(bps)} (${formatBytes(bps / 8, 1000)}/s) 以上の回線が必要です${effNote}`}
              {mode === "size" && `${formatBps(bps)} の回線なら、${formatDuration(resultSeconds)} でおよそ ${formatBytes(resultBytes, base)} 送れます${effNote}`}
            </div>
          </div>

          <div className="ts-grid">
            <SpeedCard bps={bps} efficiency={efficiency} base={base} />
            {mode === "size" ? (
              <AmountTable bps={bps} efficiency={efficiency} base={base} />
            ) : (
              <TimeTable bytes={resultBytes} efficiency={efficiency} base={base} />
            )}
            <BitByteCard />
          </div>
        </>
      ) : (
        <div className="sn-summary">
          <div className="sn-summary-sub">数を入れると計算します (例: 1.5・500)</div>
        </div>
      )}
    </>
  );
}

function Field<T extends string>({
  label,
  text,
  onText,
  unit,
  units,
  onUnit,
  ok,
}: {
  label: string;
  text: string;
  onText: (v: string) => void;
  unit: T;
  units: T[];
  onUnit: (v: T) => void;
  ok: boolean;
}) {
  return (
    <Opt label={label}>
      <TextInput value={text} onChange={onText} className={`tr-num ${ok ? "" : "is-bad"}`} label={label} />
      <Select value={unit} onChange={onUnit} options={units.map((u) => ({ value: u, label: u }))} />
    </Opt>
  );
}

/** 速さを、いろいろな単位と、時間あたりの量に直す */
function SpeedCard({ bps, efficiency, base }: { bps: number; efficiency: number; base: SizeBase }) {
  const real = bps * efficiency;
  return (
    <Card
      title={
        <>
          速さの換算 <span className="wk-card-sub">{formatBps(bps)}{efficiency < 1 && ` (実際は ${formatBps(real)})`}</span>
        </>
      }
    >
      <ValueRow label="ビット毎秒" hint="回線の速さの表し方" value={formatBps(bps)} />
      <ValueRow label="バイト毎秒" hint="ダウンロードの速さの表し方" value={`${formatBytes(bps / 8, base)}/s`} />
      {COMMON_TIMES.slice(1, 6).map(([label, sec]) => (
        <ValueRow key={label} label={`${label}で送れる量`} value={formatBytes((real * sec) / 8, base)} />
      ))}
    </Card>
  );
}

/** そのデータを、よくある速さで送るとどれだけかかるか */
function TimeTable({ bytes, efficiency, base }: { bytes: number; efficiency: number; base: SizeBase }) {
  return (
    <Card
      title={
        <>
          よくある速さでの時間 <span className="wk-card-sub">{formatBytes(bytes, base)} を送るとき</span>
        </>
      }
    >
      <table className="wk-table">
        <thead>
          <tr>
            <th>回線の速さ</th>
            <th className="num">かかる時間</th>
          </tr>
        </thead>
        <tbody>
          {COMMON_SPEEDS.map((s) => (
            <tr key={s}>
              <td className="mono">
                {formatBps(s)} <span className="faint">({formatBytes(s / 8, 1000)}/s)</span>
              </td>
              <td className="num">{formatDuration(transferSeconds(bytes, s, efficiency))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/** その速さで、よくある時間にどれだけ送れるか */
function AmountTable({ bps, efficiency, base }: { bps: number; efficiency: number; base: SizeBase }) {
  return (
    <Card
      title={
        <>
          時間ごとに送れる量 <span className="wk-card-sub">{formatBps(bps)} の回線</span>
        </>
      }
    >
      <table className="wk-table">
        <thead>
          <tr>
            <th>時間</th>
            <th className="num">送れる量</th>
          </tr>
        </thead>
        <tbody>
          {COMMON_TIMES.map(([label, sec]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className="num mono">{formatBytes(transferableBytes(bps, sec, efficiency), base)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function BitByteCard() {
  return (
    <Card title="ビットとバイト" className="wk-span">
      <ul className="tr-notes">
        <li>
          回線の速さは <b>ビット</b> (小文字の b。Mbps など)、ファイルの大きさは <b>バイト</b> (大文字の B。MB など) で表します。
          <b>1バイト = 8ビット</b> なので、100 Mbps の回線で1秒に送れるのは 12.5 MB です。
        </li>
        <li>
          回線の速さの表示は「最大でこの速さ」という意味です。実際には混み具合や通信の手順の分だけ遅くなるので、目安を知りたいときは「実際の速さ」で割合を下げてください。
        </li>
        <li>
          ファイルの大きさの 1KB を、macOS などは 1,000 バイト、Windows は 1,024 バイトとして表示します。
          そのため同じファイルでも、Windows では少し小さい数で表示されます (10 GB のファイルなら約 9.31 GB)。
        </li>
      </ul>
    </Card>
  );
}
