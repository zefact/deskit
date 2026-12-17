/** 接続に使うターミナルの選択 (EC2に接続・SSH接続)。1つしか無いときは出さない */

import { Opt, Select } from "../components/ui";
import { terminalStore, useStore } from "../store";

const LABEL: Record<string, string> = { Terminal: "ターミナル", iTerm: "iTerm" };

/** 使うターミナル。前に選んだものが無くなっていたら、先頭のものにする */
export function useTerminal(terminals: string[]): string | undefined {
  const saved = useStore(terminalStore);
  return terminals.includes(saved) ? saved : terminals[0];
}

export function TerminalSelect({ terminals }: { terminals: string[] }) {
  const terminal = useTerminal(terminals);
  if (!terminal || terminals.length < 2) return null;
  return (
    <Opt label="開くアプリ">
      <Select value={terminal} onChange={terminalStore.set} options={terminals.map((t) => ({ value: t, label: LABEL[t] ?? t }))} />
    </Opt>
  );
}
