/** 公式サイトや GitHub の場所 */

/** 公式サイト (紹介ページ。docs/ を GitHub Pages で公開している) */
export const SITE_URL = "https://zefact.github.io/deskit/";

export const REPO_URL = "https://github.com/zefact/deskit";

/** Session Manager プラグインの入れ方 (EC2 への SSM 接続に使う) */
export const SSM_PLUGIN_URL =
  "https://docs.aws.amazon.com/ja_jp/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html";

/** そのバージョンの変更点 (GitHub Releases のページ) */
export const releaseNotesUrl = (version: string) => `${REPO_URL}/releases/tag/v${version}`;
