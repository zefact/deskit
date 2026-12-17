/** AWS のリージョン (よく使うもの) と、その呼び名 */
export const REGIONS: [string, string][] = [
  ["ap-northeast-1", "東京"],
  ["ap-northeast-3", "大阪"],
  ["ap-northeast-2", "ソウル"],
  ["ap-southeast-1", "シンガポール"],
  ["ap-southeast-2", "シドニー"],
  ["ap-south-1", "ムンバイ"],
  ["us-east-1", "バージニア北部"],
  ["us-east-2", "オハイオ"],
  ["us-west-1", "北カリフォルニア"],
  ["us-west-2", "オレゴン"],
  ["ca-central-1", "カナダ中部"],
  ["eu-west-1", "アイルランド"],
  ["eu-west-2", "ロンドン"],
  ["eu-central-1", "フランクフルト"],
  ["sa-east-1", "サンパウロ"],
];
export const regionName = (r: string | null) => REGIONS.find(([id]) => id === r)?.[1];
