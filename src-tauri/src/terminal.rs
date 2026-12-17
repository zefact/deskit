//! ターミナルを新しく開いて、コマンドを動かす (EC2 への SSM 接続と SSH 接続で使う)。
//!
//! - macOS: 動かす内容を書いた .command ファイルを作り、ターミナルか iTerm で開く
//! - Windows: 新しいコンソールを開いて、そのまま動かす

use crate::cmd;

/// ターミナルで動かす内容
#[derive(Default)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct Launch<'a> {
    /// 接続先の名前 (ターミナルの最初の行に出す)
    pub label: &'a str,
    pub program: &'a str,
    pub args: Vec<&'a str>,
    /// シェルの設定で決まっている AWS の認証情報 (AWS_PROFILE など) を使わせない
    pub clear_aws: bool,
    pub env: Vec<(&'a str, &'a str)>,
    /// 失敗とみなす終了コード (None なら 0 以外すべて)。
    /// ssh は、つながったあとは接続先で最後に動かしたコマンドの終了コードを返し、自分の失敗は 255 で知らせる
    pub failure_code: Option<u8>,
    /// 失敗したときに添える案内
    pub hint: Option<&'a str>,
}

/// 使えるターミナル (1つも無ければ、このOSには対応していない)
#[cfg(target_os = "macos")]
pub fn terminals() -> Vec<&'static str> {
    let mut list = vec!["Terminal"];
    let user_apps = dirs::home_dir().map(|h| h.join("Applications/iTerm.app"));
    if std::path::Path::new("/Applications/iTerm.app").exists() || user_apps.is_some_and(|p| p.exists()) {
        list.push("iTerm");
    }
    list
}

#[cfg(windows)]
pub fn terminals() -> Vec<&'static str> {
    vec!["Console"]
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn terminals() -> Vec<&'static str> {
    Vec::new()
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// ターミナルに開かせるスクリプト。
/// 一時的な認証情報が入ることがあるので、動き始めたら最初に自分自身を消す
#[cfg(any(target_os = "macos", test))]
pub(crate) fn mac_script(l: &Launch) -> String {
    let mut s = String::from("#!/bin/bash\nrm -f -- \"$0\"\n");
    if l.clear_aws {
        s.push_str("unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_SECURITY_TOKEN\n");
    }
    s.push_str("export PATH=\"$PATH:/opt/homebrew/bin:/usr/local/bin\"\n");
    for (k, v) in &l.env {
        s.push_str(&format!("export {k}={}\n", shell_quote(v)));
    }
    // 接続先で押した Ctrl+C などで、このスクリプトのほうが止まらないようにする
    s.push_str("trap : INT QUIT TSTP\nclear\n");
    s.push_str(&format!("printf '%s\\n' {}\n", shell_quote(&format!("{} に接続します (終わるときは exit)", l.label))));
    let quoted: Vec<String> = l.args.iter().map(|a| shell_quote(a)).collect();
    s.push_str(&format!("{} {}\nstatus=$?\n", l.program, quoted.join(" ")));
    let failed = match l.failure_code {
        Some(code) => format!("[ $status -eq {code} ]"),
        None => "[ $status -ne 0 ]".to_string(),
    };
    s.push_str(&format!(
        "if {failed}; then printf '\\n%s\\n' \"接続できなかったか、途中で切れました (終了コード $status)\"; fi\n"
    ));
    if let Some(h) = l.hint {
        s.push_str(&format!("if {failed}; then printf '%s\\n' {}; fi\n", shell_quote(h)));
    }
    s.push_str("exit $status\n");
    s
}

/// 接続用のファイルを置くフォルダ (アプリのデータフォルダの中)
#[cfg(target_os = "macos")]
const DIR: &str = "terminal";

#[cfg(target_os = "macos")]
pub async fn open(app: &tauri::AppHandle, terminal: &str, launch: Launch<'_>) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    use std::time::Duration;
    use tauri::Manager;

    if !terminals().contains(&terminal) {
        return Err(format!("{terminal} が見つかりません"));
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join(DIR);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .map_err(|e| format!("フォルダを作れませんでした: {e}"))?;
    let path = dir.join(format!("connect-{}.command", jiff::Timestamp::now().as_microsecond()));
    // 作った瞬間から本人だけが読めるように、権限を付けて作る
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o700)
        .open(&path)
        .and_then(|mut f| f.write_all(mac_script(&launch).as_bytes()))
        .map_err(|e| format!("接続用のファイルを作れませんでした: {e}"))?;

    let mut c = cmd::command("/usr/bin/open");
    c.args(["-a", terminal]).arg(&path);
    let opened = match cmd::run(c, "open", Duration::from_secs(20)).await {
        Ok(o) if o.success() => Ok(()),
        Ok(o) => Err(format!("ターミナルを開けませんでした: {}", o.error_text())),
        Err(e) => Err(e),
    };
    if opened.is_err() {
        let _ = std::fs::remove_file(&path);
    } else {
        // ふつうはスクリプトが自分で消える。ターミナル側で動かなかったときのために、あとで確かめて消す
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let _ = std::fs::remove_file(&path);
        });
    }
    opened
}

/// 認証情報はファイルに書かず、新しく開くコンソールの環境変数として渡す
#[cfg(windows)]
pub async fn open(_app: &tauri::AppHandle, _terminal: &str, launch: Launch<'_>) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    let mut c = std::process::Command::new("cmd.exe");
    c.args(["/K", launch.program]).args(&launch.args).env("PATH", cmd::search_path());
    if launch.clear_aws {
        for (k, _) in std::env::vars_os() {
            if k.to_string_lossy().to_ascii_uppercase().starts_with("AWS_") {
                c.env_remove(k);
            }
        }
    }
    c.envs(launch.env)
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("ターミナルを開けませんでした: {e}"))
}

#[cfg(not(any(target_os = "macos", windows)))]
pub async fn open(_app: &tauri::AppHandle, _terminal: &str, _launch: Launch<'_>) -> Result<(), String> {
    Err("このOSでは、ターミナルを開いての接続には対応していません".into())
}

/// 前回、消す前にアプリが終わって残った接続用のファイルを片付ける
pub fn clean_up(_app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        if let Ok(dir) = _app.path().app_data_dir() {
            let _ = std::fs::remove_dir_all(dir.join(DIR));
        }
    }
}
