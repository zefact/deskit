//! EC2 への SSM (Session Manager) 接続。
//!
//! - 一覧は aws ec2 describe-instances と aws ssm describe-instance-information を合わせて作る
//! - 接続は、ターミナルを開いて aws ssm start-session を動かす
//! - MFA が要るプロファイルでは、6桁のコードで一時的な認証情報を取り、期限まで使い回す。
//!   一時的な認証情報はアプリのメモリーにだけ置き、画面へは返さない

use crate::aws_profiles::{aws_command, check_mfa_serial, check_name, config_section, paths, read_ini, write_both};
use crate::cmd::{self, run, CmdOutput};
use crate::ini::Ini;
use crate::terminal::{self, Launch};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

const LIST_TIMEOUT: Duration = Duration::from_secs(60);
const STS_TIMEOUT: Duration = Duration::from_secs(25);
/// ブラウザでのログインを待つ時間
const SSO_TIMEOUT: Duration = Duration::from_secs(300);
/// アクセスキーの MFA で取る一時的な認証情報の長さ (12時間)
const KEY_SESSION_SECONDS: &str = "43200";
/// 期限の間際の認証情報は使わない
const EXPIRY_MARGIN_SECONDS: i64 = 60;
/// MFA を設定していないプロファイルで、接続に失敗したときの案内
const MFA_HINT: &str =
    "AccessDenied や explicit deny と出ているときは、MFA が必要なアカウントかもしれません。Deskit の「EC2に接続」の画面で「MFA で認証する」を押してください";

// ======================= 認証のしかた =======================

/// ロールを引き受けるときの設定
#[derive(Debug, Clone, PartialEq, Eq)]
struct RolePlan {
    arn: String,
    /// ロールを引き受けるもとのプロファイル (自分自身のこともある)
    source: String,
    external_id: Option<String>,
    session_name: Option<String>,
    duration: Option<String>,
}

/// そのプロファイルで AWS を使う前に、何が要るか
#[derive(Debug, Clone, PartialEq, Eq)]
enum Plan {
    /// そのまま aws コマンドに任せる
    Direct,
    /// ブラウザでのログイン (`aws sso login`) が要ることがある
    Sso { login_profile: String },
    /// 6桁のコードで一時的な認証情報を取る
    Mfa { serial: String, role: Option<RolePlan> },
}

fn lookup(config: &Ini, credentials: &Ini, profile: &str, key: &str) -> Option<String> {
    credentials
        .get(profile, key)
        .or_else(|| config.get(&config_section(profile), key))
        .filter(|v| !v.trim().is_empty())
}

fn uses_sso(config: &Ini, profile: &str) -> bool {
    config
        .entries(&config_section(profile))
        .iter()
        .any(|(k, _)| k.starts_with("sso_"))
}

/// source_profile をたどって、SSO でログインするプロファイルを探す
fn sso_login_profile(config: &Ini, credentials: &Ini, profile: &str) -> Option<String> {
    let mut name = profile.to_string();
    for _ in 0..5 {
        if uses_sso(config, &name) {
            return Some(name);
        }
        name = lookup(config, credentials, &name, "source_profile").filter(|n| *n != name)?;
    }
    None
}

fn plan_of(config: &Ini, credentials: &Ini, profile: &str) -> Plan {
    let get = |k: &str| lookup(config, credentials, profile, k);
    // aws コマンドと同じく、role_arn があればアクセスキーよりロールを優先する
    let role = match (get("role_arn"), get("source_profile")) {
        (Some(arn), Some(source)) => Some(RolePlan {
            arn,
            source,
            external_id: get("external_id"),
            session_name: get("role_session_name"),
            duration: get("duration_seconds"),
        }),
        _ => None,
    };
    if let Some(serial) = get("mfa_serial") {
        // アクセスキーだけのとき。すでに一時的なキーなら、さらに取ることはできないのでそのまま使う
        let plain_keys = get("role_arn").is_none()
            && get("aws_access_key_id").is_some()
            && get("aws_session_token").is_none();
        if role.is_some() || plain_keys {
            return Plan::Mfa { serial, role };
        }
    }
    match sso_login_profile(config, credentials, profile) {
        Some(login_profile) => Plan::Sso { login_profile },
        None => Plan::Direct,
    }
}

/// MFA をまだ設定していないプロファイルに、MFAデバイスを足せば使えるようになるか
fn can_add_mfa(config: &Ini, credentials: &Ini, profile: &str) -> bool {
    if plan_of(config, credentials, profile) != Plan::Direct {
        return false;
    }
    let mut with_mfa = Ini::parse(&config.to_text());
    with_mfa.set(&config_section(profile), "mfa_serial", "x");
    matches!(plan_of(&with_mfa, credentials, profile), Plan::Mfa { .. })
}

fn load_plan(profile: &str) -> Result<Plan, String> {
    let p = paths()?;
    Ok(plan_of(&read_ini(&p.config), &read_ini(&p.credentials), profile))
}

// ======================= 一時的な認証情報 =======================

/// MFA で取った一時的な認証情報。ログに出ないよう Debug は付けない
#[derive(Clone)]
pub struct Session {
    access_key_id: String,
    secret_access_key: String,
    session_token: String,
    expires: Timestamp,
    /// 取ったときの設定。編集で変わっていたら使わない
    made_for: String,
}

impl Session {
    pub fn env(&self) -> [(&'static str, &str); 3] {
        [
            ("AWS_ACCESS_KEY_ID", &self.access_key_id),
            ("AWS_SECRET_ACCESS_KEY", &self.secret_access_key),
            ("AWS_SESSION_TOKEN", &self.session_token),
        ]
    }

    fn usable(&self, made_for: &str, now: Timestamp) -> bool {
        self.made_for == made_for && self.expires.as_second() - now.as_second() > EXPIRY_MARGIN_SECONDS
    }
}

fn sessions() -> MutexGuard<'static, HashMap<String, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    SESSIONS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 認証にかかわる設定をまとめた文字列 (変わったかどうかを見るためのもの。秘密の値は含めない)
fn made_for(config: &Ini, credentials: &Ini, profile: &str, plan: &Plan) -> String {
    let source = match plan {
        Plan::Mfa { role: Some(r), .. } => r.source.as_str(),
        _ => profile,
    };
    let key = lookup(config, credentials, source, "aws_access_key_id").unwrap_or_default();
    format!("{plan:?}|{key}")
}

/// そのプロファイルで取ってあり、まだ使える一時的な認証情報
pub fn session_for(profile: &str) -> Option<Session> {
    let saved = sessions().get(profile).cloned()?;
    let p = paths().ok()?;
    let (config, credentials) = (read_ini(&p.config), read_ini(&p.credentials));
    let plan = plan_of(&config, &credentials, profile);
    if saved.usable(&made_for(&config, &credentials, profile, &plan), Timestamp::now()) {
        return Some(saved);
    }
    sessions().remove(profile);
    None
}

fn parse_session(stdout: &str, made_for: String) -> Option<Session> {
    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct Credentials {
        access_key_id: String,
        secret_access_key: String,
        session_token: String,
        expiration: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct Response {
        credentials: Credentials,
    }
    let c = serde_json::from_str::<Response>(stdout).ok()?.credentials;
    Some(Session {
        expires: c.expiration.parse().ok()?,
        access_key_id: c.access_key_id,
        secret_access_key: c.secret_access_key,
        session_token: c.session_token,
        made_for,
    })
}

fn check_code(code: &str) -> Result<(), String> {
    if code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()) {
        Ok(())
    } else {
        Err("MFA のコードは6桁の数字で入力してください".into())
    }
}

fn mfa_error(text: String) -> String {
    if text.contains("invalid MFA one time pass code") {
        "コードが正しくないか、もう使ったコードです。次のコードに変わるのを待って入力してください".into()
    } else if text.contains("MultiFactorAuthentication failed") {
        format!("MFA の認証に失敗しました。MFAデバイスの設定が合っているか確認してください\n{text}")
    } else {
        text
    }
}

/// 6桁のコードで一時的な認証情報を取り、期限まで覚えておく。
/// serial は、MFAデバイスをまだ設定していないプロファイルで使う。認証できたら、プロファイルに保存する
#[tauri::command]
pub async fn aws_mfa_login(
    app: tauri::AppHandle,
    profile: String,
    code: String,
    serial: Option<String>,
) -> Result<(), String> {
    check_name(&profile)?;
    check_code(&code)?;
    let p = paths()?;
    let (mut config, credentials) = (read_ini(&p.config), read_ini(&p.credentials));
    let new_serial = serial.map(|s| s.trim().to_string());
    if let Some(s) = &new_serial {
        check_mfa_serial(s)?;
        config.set(&config_section(&profile), "mfa_serial", s);
    }
    let plan = plan_of(&config, &credentials, &profile);
    let Plan::Mfa { serial, role } = &plan else {
        return Err("このプロファイルには MFAデバイスが設定されていません".into());
    };

    // 前に取った認証情報が混ざると失敗するので、先に消す
    sessions().remove(&profile);
    let (caller, mut args): (&str, Vec<&str>) = match role {
        Some(r) => {
            let mut a = vec![
                "sts",
                "assume-role",
                "--role-arn",
                &r.arn,
                "--role-session-name",
                r.session_name.as_deref().unwrap_or("deskit"),
            ];
            if let Some(id) = &r.external_id {
                a.extend(["--external-id", id]);
            }
            if let Some(d) = &r.duration {
                a.extend(["--duration-seconds", d]);
            }
            (&r.source, a)
        }
        None => (&profile, vec!["sts", "get-session-token", "--duration-seconds", KEY_SESSION_SECONDS]),
    };
    let region = lookup(&config, &credentials, &profile, "region");
    if let Some(r) = &region {
        args.extend(["--region", r]);
    }
    args.extend(["--serial-number", serial, "--token-code", &code]);

    let command = if role.is_some() && caller == profile {
        // 自分自身のキーでロールを引き受ける設定。--profile を付けるとロールの引き受けが
        // もう一度走ってしまうので、キーを環境変数で渡す
        let keys = ["aws_access_key_id", "aws_secret_access_key"].map(|k| lookup(&config, &credentials, &profile, k));
        let [Some(id), Some(secret)] = keys else {
            return Err("ロールを引き受けるためのアクセスキーが見つかりません".into());
        };
        let mut c = crate::aws_profiles::aws_base(&args);
        c.env("AWS_ACCESS_KEY_ID", id).env("AWS_SECRET_ACCESS_KEY", secret);
        c
    } else {
        check_name(caller)?;
        aws_command(caller, &args)
    };
    let out = run(command, "aws", STS_TIMEOUT).await?;
    if !out.success() {
        return Err(mfa_error(out.error_text()));
    }
    let session = parse_session(&out.stdout, made_for(&config, &credentials, &profile, &plan))
        .ok_or("aws の応答を読めませんでした")?;
    if let Some(s) = &new_serial {
        // 認証を待つあいだに設定ファイルが変わっていても消さないよう、読み直してから書く
        let (mut config, credentials) = (read_ini(&p.config), read_ini(&p.credentials));
        config.set(&config_section(&profile), "mfa_serial", s);
        write_both(&app, &p, &config, &credentials)?;
    }
    sessions().insert(profile, session);
    Ok(())
}

/// SSO のログイン。ブラウザが開くので、終わるまで待つ
#[tauri::command]
pub async fn aws_sso_login(profile: String) -> Result<(), String> {
    check_name(&profile)?;
    let Plan::Sso { login_profile } = load_plan(&profile)? else {
        return Err("このプロファイルは SSO を使っていません".into());
    };
    check_name(&login_profile)?;
    let out = run(aws_command(&login_profile, &["sso", "login"]), "aws", SSO_TIMEOUT).await?;
    if out.success() {
        Ok(())
    } else {
        Err(out.error_text())
    }
}

/// そのキーのユーザーに登録されている MFAデバイス (編集画面で選ぶため)
#[tauri::command]
pub async fn aws_mfa_devices(profile: String) -> Result<Vec<String>, String> {
    check_name(&profile)?;
    let p = paths()?;
    let (config, credentials) = (read_ini(&p.config), read_ini(&p.credentials));
    // ロールのときは、引き受けるもとのユーザーのデバイスを見る
    let owner = lookup(&config, &credentials, &profile, "source_profile").unwrap_or(profile);
    check_name(&owner)?;
    let args = ["iam", "list-mfa-devices", "--query", "MFADevices[].SerialNumber"];
    let out = run(aws_command(&owner, &args), "aws", STS_TIMEOUT).await?;
    if !out.success() {
        return Err(out.error_text());
    }
    let list: Vec<String> =
        serde_json::from_str(&out.stdout).map_err(|_| "aws の応答を読めませんでした".to_string())?;
    // パスキー・セキュリティキーはコードを出さないので、aws コマンドでは使えない
    Ok(list.into_iter().filter(|s| !s.contains(":u2f/")).collect())
}

// ======================= 一覧 =======================

#[derive(Deserialize)]
struct Ec2Row {
    id: String,
    name: Option<String>,
    state: Option<String>,
    ip: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    os: Option<String>,
}

#[derive(Deserialize)]
struct SsmRow {
    id: String,
    ping: Option<String>,
    name: Option<String>,
    ip: Option<String>,
    os: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Instance {
    pub id: String,
    pub name: Option<String>,
    pub ip: Option<String>,
    pub instance_type: Option<String>,
    pub os: Option<String>,
    /// online: つなげる / offline: SSM の応答がない / unmanaged: SSM に登録されていない /
    /// stopped: 起動していない / unknown: SSM の状態を調べられなかった
    pub status: &'static str,
}

const EC2_QUERY: &str = "Reservations[].Instances[].{id:InstanceId,state:State.Name,ip:PrivateIpAddress,type:InstanceType,os:PlatformDetails,name:Tags[?Key=='Name']|[0].Value}";
const SSM_QUERY: &str =
    "InstanceInformationList[].{id:InstanceId,ping:PingStatus,name:ComputerName,ip:IPAddress,os:PlatformName}";

/// EC2 の一覧に SSM の状態を重ねる。EC2 を読めなければ、SSM に登録されているものだけを出す
fn merge(ec2: Option<Vec<Ec2Row>>, ssm: Option<Vec<SsmRow>>) -> Vec<Instance> {
    let ping_status = |p: &SsmRow| if p.ping.as_deref() == Some("Online") { "online" } else { "offline" };
    let mut list: Vec<Instance> = match (ec2, &ssm) {
        (Some(rows), _) => rows
            .into_iter()
            .map(|r| {
                let status = if r.state.as_deref() != Some("running") {
                    "stopped"
                } else {
                    match &ssm {
                        None => "unknown",
                        Some(s) => s.iter().find(|x| x.id == r.id).map_or("unmanaged", ping_status),
                    }
                };
                Instance { id: r.id, name: r.name, ip: r.ip, instance_type: r.kind, os: r.os, status }
            })
            .collect(),
        (None, Some(rows)) => rows
            .iter()
            .filter(|r| r.id.starts_with("i-"))
            .map(|r| Instance {
                id: r.id.clone(),
                name: r.name.clone(),
                ip: r.ip.clone(),
                instance_type: None,
                os: r.os.clone(),
                status: ping_status(r),
            })
            .collect(),
        (None, None) => Vec::new(),
    };
    // つなげるものを先に、その中では名前の順
    let rank = |s: &str| match s {
        "online" => 0,
        "unknown" => 1,
        "offline" | "unmanaged" => 2,
        _ => 3,
    };
    list.sort_by(|a, b| {
        (rank(a.status), a.name.is_none(), &a.name, &a.id).cmp(&(rank(b.status), b.name.is_none(), &b.name, &b.id))
    });
    list
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Ec2List {
    /// ok: 読めた / mfa: コードが要る / sso: ブラウザでのログインが要る
    pub auth: &'static str,
    pub mfa_serial: Option<String>,
    /// MFA で取った認証情報の期限 (ミリ秒)
    pub expires_at: Option<i64>,
    pub instances: Vec<Instance>,
    pub ec2_error: Option<String>,
    pub ssm_error: Option<String>,
    /// MFAデバイスを設定していないが、設定すれば MFA で認証できるプロファイルか
    pub can_add_mfa: bool,
    /// MFA で認証すると読めるようになるかもしれない
    pub maybe_mfa: bool,
    /// Session Manager プラグインのバージョン (入っていなければ None)
    pub plugin: Option<String>,
    /// 選べるターミナル
    pub terminals: Vec<&'static str>,
}

fn needs_sso_login(text: &str) -> bool {
    ["aws sso login", "SSO session", "SSO Token", "SSOToken", "Token has expired and refresh failed"]
        .iter()
        .any(|s| text.contains(s))
}

fn is_expired(text: &str) -> bool {
    ["ExpiredToken", "RequestExpired", "security token included in the request is expired"]
        .iter()
        .any(|s| text.contains(s))
}

fn is_denied(text: &str) -> bool {
    ["UnauthorizedOperation", "AccessDenied", "not authorized to perform"].iter().any(|s| text.contains(s))
}

fn check_region(region: &str) -> Result<(), String> {
    let ok = !region.is_empty()
        && region.len() <= 32
        && region.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !region.starts_with('-');
    if ok {
        Ok(())
    } else {
        Err("リージョンは ap-northeast-1 のように入力してください".into())
    }
}

fn read_rows<T: serde::de::DeserializeOwned>(out: Result<CmdOutput, String>) -> Result<Vec<T>, String> {
    let out = out?;
    if !out.success() {
        return Err(out.error_text());
    }
    serde_json::from_str(&out.stdout).map_err(|_| "aws の応答を読めませんでした".to_string())
}

async fn plugin_version() -> Option<String> {
    let mut c = cmd::command("session-manager-plugin");
    c.arg("--version");
    let out = run(c, "session-manager-plugin", Duration::from_secs(10)).await.ok()?;
    out.success().then(|| out.stdout.trim().to_string())
}

/// 一覧を除いた、接続の前に分かること (AWS には問い合わせない)
async fn status(profile: &str, plan: &Plan) -> Result<Ec2List, String> {
    let session = session_for(profile);
    let mut list = Ec2List {
        auth: "ok",
        terminals: terminal::terminals(),
        expires_at: session.as_ref().map(|s| s.expires.as_millisecond()),
        plugin: plugin_version().await,
        ..Default::default()
    };
    match plan {
        Plan::Direct => {
            let p = paths()?;
            list.can_add_mfa = can_add_mfa(&read_ini(&p.config), &read_ini(&p.credentials), profile);
        }
        Plan::Mfa { serial, .. } => {
            list.mfa_serial = Some(serial.clone());
            if session.is_none() {
                list.auth = "mfa";
            }
        }
        Plan::Sso { .. } => {}
    }
    Ok(list)
}

/// 接続の画面を開いたときの状態。一覧は読まない (台数が多いと時間がかかり、回数の制限にも当たるため)
#[tauri::command]
pub async fn aws_ec2_status(profile: String) -> Result<Ec2List, String> {
    check_name(&profile)?;
    status(&profile, &load_plan(&profile)?).await
}

#[tauri::command]
pub async fn aws_ec2_list(profile: String, region: String) -> Result<Ec2List, String> {
    check_name(&profile)?;
    check_region(&region)?;
    let plan = load_plan(&profile)?;
    let mut list = status(&profile, &plan).await?;
    if list.auth != "ok" {
        return Ok(list);
    }

    let ec2_args = [
        "ec2",
        "describe-instances",
        "--region",
        &region,
        "--filters",
        "Name=instance-state-name,Values=pending,running,stopping,stopped",
        "--query",
        EC2_QUERY,
    ];
    // 何も指定しないと10台ずつ読むので、台数が多いと問い合わせの回数の制限に当たる。一度に読める上限の50台にする
    let ssm_args =
        ["ssm", "describe-instance-information", "--region", &region, "--page-size", "50", "--query", SSM_QUERY];
    // それでも制限に当たったら、間を空けながら読み直す (ほかの人やシステムの問い合わせとも合わせて数えられるため)
    let patient = |args: &[&str]| {
        let mut c = aws_command(&profile, args);
        c.env("AWS_RETRY_MODE", "standard").env("AWS_MAX_ATTEMPTS", "6");
        c
    };
    let (ec2, ssm) = tokio::join!(
        run(patient(&ec2_args), "aws", LIST_TIMEOUT),
        run(patient(&ssm_args), "aws", LIST_TIMEOUT),
    );
    let ec2 = read_rows::<Ec2Row>(ec2);
    let ssm = read_rows::<SsmRow>(ssm);
    if let (Err(a), Err(b)) = (&ec2, &ssm) {
        if matches!(plan, Plan::Sso { .. }) && (needs_sso_login(a) || needs_sso_login(b)) {
            list.auth = "sso";
            return Ok(list);
        }
        if matches!(plan, Plan::Mfa { .. }) && (is_expired(a) || is_expired(b)) {
            sessions().remove(&profile);
            list.auth = "mfa";
            return Ok(list);
        }
        list.maybe_mfa = list.can_add_mfa && (is_denied(a) || is_denied(b));
    }
    list.ec2_error = ec2.as_ref().err().cloned();
    list.ssm_error = ssm.as_ref().err().cloned();
    list.instances = merge(ec2.ok(), ssm.ok());
    Ok(list)
}

// ======================= 接続 =======================

/// i-0123456789abcdef0 の形 (Systems Manager に登録した機器の mi-… も受け付ける)
fn check_instance_id(id: &str) -> Result<(), String> {
    let hex = id.strip_prefix("mi-").or_else(|| id.strip_prefix("i-")).unwrap_or("");
    if (8..=17).contains(&hex.len()) && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        Ok(())
    } else {
        Err("インスタンスIDは i-0123456789abcdef0 のように入力してください".into())
    }
}

/// ターミナルで動かす aws コマンドの引数
fn session_args<'a>(instance: &'a str, region: &'a str, profile: Option<&'a str>) -> Vec<&'a str> {
    let mut a = vec!["ssm", "start-session", "--target", instance, "--region", region];
    if let Some(p) = profile {
        a.extend(["--profile", p]);
    }
    a
}

/// ターミナルで動かす内容。認証情報を渡すときも渡さないときも、シェルの設定で決まっているものは使わせない
fn launch<'a>(label: &'a str, args: Vec<&'a str>, session: Option<&'a Session>, hint: Option<&'a str>) -> Launch<'a> {
    Launch {
        label,
        program: "aws",
        args,
        clear_aws: true,
        env: session.iter().flat_map(|s| s.env()).collect(),
        failure_code: None,
        hint,
    }
}

/// ターミナルを開いて接続する。
/// 返り値は ok: 開いた / mfa: コードが要る (期限が切れたときも) / sso: ブラウザでのログインが要る
#[tauri::command]
pub async fn aws_ec2_connect(
    app: tauri::AppHandle,
    profile: String,
    region: String,
    instance_id: String,
    name: Option<String>,
    terminal: String,
) -> Result<&'static str, String> {
    check_name(&profile)?;
    check_region(&region)?;
    check_instance_id(&instance_id)?;
    let session = session_for(&profile);
    let plan = load_plan(&profile)?;
    if session.is_none() && matches!(plan, Plan::Mfa { .. }) {
        return Ok("mfa");
    }
    if matches!(plan, Plan::Sso { .. }) {
        // 手元に残っているログインがまだ使えるかを確かめる (出てくる認証情報は使わずに捨てる)
        let mut c = crate::aws_profiles::aws_base(&[]);
        c.args(["configure", "export-credentials", "--profile", &profile]);
        let out = run(c, "aws", STS_TIMEOUT).await?;
        if !out.success() {
            let text = out.error_text();
            return if needs_sso_login(&text) { Ok("sso") } else { Err(text) };
        }
    }
    let hint = (plan == Plan::Direct).then_some(MFA_HINT);
    // 名前は AWS のタグの値なので、ターミナルの表示を崩す制御文字を除く
    let name: String = name.unwrap_or_default().chars().filter(|c| !c.is_control()).take(80).collect();
    let label = if name.is_empty() { instance_id.clone() } else { format!("{name} ({instance_id})") };
    let args = session_args(&instance_id, &region, session.is_none().then_some(profile.as_str()));
    terminal::open(&app, &terminal, launch(&label, args, session.as_ref(), hint)).await?;
    Ok("ok")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::{mac_script, shell_quote};

    const CONFIG: &str = "[profile keys-mfa]\nregion = ap-northeast-1\nmfa_serial = arn:aws:iam::111122223333:mfa/taro\n\n[profile admin]\nrole_arn = arn:aws:iam::111122223333:role/Admin\nsource_profile = plain\nmfa_serial = arn:aws:iam::111122223333:mfa/taro\nexternal_id = ext\n\n[profile role-only]\nrole_arn = arn:aws:iam::111122223333:role/Read\nsource_profile = plain\n\n[profile corp]\nsso_session = corp\n\n[profile via-sso]\nrole_arn = arn:aws:iam::111122223333:role/X\nsource_profile = corp\n\n[profile loop]\nrole_arn = arn:aws:iam::111122223333:role/Y\nsource_profile = loop\n";
    const CREDS: &str = "[plain]\naws_access_key_id = AKIAPLAIN\naws_secret_access_key = s\n\n[keys-mfa]\naws_access_key_id = AKIAMFA\naws_secret_access_key = s\n\n[temp]\naws_access_key_id = ASIATEMP\naws_secret_access_key = s\naws_session_token = t\nmfa_serial = arn:aws:iam::111122223333:mfa/taro\n";

    fn plan(name: &str) -> Plan {
        plan_of(&Ini::parse(CONFIG), &Ini::parse(CREDS), name)
    }

    fn session(secs: i64) -> Session {
        Session {
            access_key_id: "ASIAX".into(),
            secret_access_key: "se/cr+et=".into(),
            session_token: "tok'en".into(),
            expires: Timestamp::now() + jiff::SignedDuration::from_secs(secs),
            made_for: "a".into(),
        }
    }

    #[test]
    fn picks_how_to_sign_in() {
        assert_eq!(plan("plain"), Plan::Direct);
        assert!(matches!(plan("keys-mfa"), Plan::Mfa { role: None, .. }));
        match plan("admin") {
            Plan::Mfa { role: Some(r), serial } => {
                assert_eq!((r.source.as_str(), r.external_id.as_deref()), ("plain", Some("ext")));
                assert!(serial.ends_with("mfa/taro"));
            }
            p => panic!("{p:?}"),
        }
        assert_eq!(plan("role-only"), Plan::Direct);
        assert_eq!(plan("corp"), Plan::Sso { login_profile: "corp".into() });
        assert_eq!(plan("via-sso"), Plan::Sso { login_profile: "corp".into() });
        // 自分自身をさす設定でも止まらない・一時的なキーはそのまま使う
        assert_eq!(plan("loop"), Plan::Direct);
        assert_eq!(plan("temp"), Plan::Direct);

        // あとから MFAデバイスを足せるもの。config に節がないプロファイル (plain) でもよい
        let can = |name: &str| can_add_mfa(&Ini::parse(CONFIG), &Ini::parse(CREDS), name);
        assert!(can("plain") && can("role-only"));
        assert!(!can("keys-mfa") && !can("corp") && !can("temp"));
    }

    #[test]
    fn session_expires_and_follows_settings() {
        let now = Timestamp::now();
        assert!(session(3600).usable("a", now));
        assert!(!session(30).usable("a", now));
        assert!(!session(3600).usable("b", now));
        let json = r#"{"Credentials":{"AccessKeyId":"ASIA1","SecretAccessKey":"s","SessionToken":"t","Expiration":"2026-12-17T12:00:00+00:00"}}"#;
        let s = parse_session(json, "x".into()).unwrap();
        assert_eq!((s.access_key_id.as_str(), s.expires.as_second()), ("ASIA1", 1_797_508_800));
        assert!(parse_session("{}", "x".into()).is_none());
    }

    #[test]
    fn merges_ec2_and_ssm() {
        let ec2 = || -> Vec<Ec2Row> {
            serde_json::from_str(
                r#"[{"id":"i-3","state":"stopped","ip":null,"type":"t3.micro","os":"Linux/UNIX","name":null},
                    {"id":"i-2","state":"running","ip":"10.0.0.2","type":"t3.micro","os":"Linux/UNIX","name":"web"},
                    {"id":"i-4","state":"running","ip":"10.0.0.4","type":"t3.micro","os":"Windows","name":"none"},
                    {"id":"i-1","state":"running","ip":"10.0.0.1","type":"t3.micro","os":"Linux/UNIX","name":"batch"}]"#,
            )
            .unwrap()
        };
        let ssm = || -> Vec<SsmRow> {
            serde_json::from_str(
                r#"[{"id":"i-1","ping":"Online","name":"ip-10-0-0-1","ip":"10.0.0.1","os":"Amazon Linux"},
                    {"id":"i-2","ping":"ConnectionLost","name":"h","ip":"10.0.0.2","os":"Amazon Linux"},
                    {"id":"mi-9","ping":"Online","name":"onprem","ip":null,"os":"Ubuntu"}]"#,
            )
            .unwrap()
        };
        let show = |l: Vec<Instance>| l.into_iter().map(|i| format!("{}:{}", i.id, i.status)).collect::<Vec<_>>();
        assert_eq!(show(merge(Some(ec2()), Some(ssm()))), ["i-1:online", "i-4:unmanaged", "i-2:offline", "i-3:stopped"]);
        assert_eq!(show(merge(Some(ec2()), None)), ["i-1:unknown", "i-4:unknown", "i-2:unknown", "i-3:stopped"]);
        assert_eq!(show(merge(None, Some(ssm()))), ["i-1:online", "i-2:offline"]);
        assert!(merge(None, None).is_empty());
    }

    #[test]
    fn checks_input() {
        assert!(check_instance_id("i-0123456789abcdef0").is_ok());
        assert!(check_instance_id("i-12345678").is_ok());
        assert!(check_instance_id("mi-0123456789abcdef0").is_ok());
        for bad in ["", "i-", "i-XYZ45678", "i-12345678; rm", "0123456789abcdef0"] {
            assert!(check_instance_id(bad).is_err(), "{bad}");
        }
        assert!(check_region("ap-northeast-1").is_ok());
        assert!(check_region("--profile").is_err() && check_region("a b").is_err() && check_region("").is_err());
        assert!(check_code("012345").is_ok());
        assert!(check_code("12345").is_err() && check_code("12345a").is_err());
    }

    #[test]
    fn reads_errors() {
        assert!(needs_sso_login("Error loading SSO Token: Token for corp does not exist"));
        assert!(needs_sso_login("The SSO session associated with this profile has expired or is otherwise invalid. To refresh this SSO session run aws sso login"));
        assert!(!needs_sso_login("AccessDenied"));
        assert!(is_expired("An error occurred (ExpiredTokenException) when calling"));
        assert!(mfa_error("MultiFactorAuthentication failed with invalid MFA one time pass code. ".into()).starts_with("コードが"));
    }

    #[test]
    fn script_quotes_and_removes_itself() {
        let args = session_args("i-12345678", "ap-northeast-1", None);
        let s = mac_script(&launch("it's web", args, Some(&session(60)), None));
        assert!(s.starts_with("#!/bin/bash\nrm -f -- \"$0\"\nunset AWS_PROFILE"));
        assert!(s.contains("export AWS_SESSION_TOKEN='tok'\\''en'\n"));
        assert!(s.contains("'it'\\''s web に接続します"));
        assert!(s.contains("aws 'ssm' 'start-session' '--target' 'i-12345678' '--region' 'ap-northeast-1'\n"));
        // 認証情報を渡さないときは、プロファイルを指定する
        let s = mac_script(&launch("x", session_args("i-12345678", "us-east-1", Some("dev")), None, Some("MFA を'設定")));
        assert!(s.contains("printf '%s\\n' 'MFA を'\\''設定'; fi\n"));
        assert!(s.contains("'--profile' 'dev'\n") && !s.contains("export AWS_"));
    }

    /// スクリプトを本物の bash で動かし、自分を消すこと・環境変数・引数・終了コードを確かめる
    /// (aws の代わりに、受け取った値を書き出す見本のコマンドを置く)
    #[cfg(unix)]
    #[test]
    fn script_runs() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let exec = |name: &str, text: &str| {
            let p = dir.path().join(name);
            std::fs::write(&p, text).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
            p
        };
        exec("aws", "#!/bin/bash\necho \"args=$*\"\necho \"key=$AWS_ACCESS_KEY_ID token=$AWS_SESSION_TOKEN profile=$AWS_PROFILE\"\nexit 3\n");
        let args = session_args("i-12345678", "ap-northeast-1", None);
        let script = exec("connect.command", &mac_script(&launch("it's web", args, Some(&session(60)), None)));
        let out = std::process::Command::new(&script)
            .env("PATH", format!("{}:/usr/bin:/bin", dir.path().display()))
            .env("TERM", "xterm")
            .env("AWS_PROFILE", "other")
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains("it's web に接続します"), "{text}");
        assert!(text.contains("args=ssm start-session --target i-12345678 --region ap-northeast-1\n"), "{text}");
        assert!(text.contains("key=ASIAX token=tok'en profile=\n"), "{text}");
        assert!(text.contains("終了コード 3"), "{text}");
        assert_eq!(out.status.code(), Some(3));
        assert!(!script.exists());
    }

    /// 本物のターミナルで動くかを手元で確かめる (aws は見本のコマンドに差し替えるので、AWS にはつながない)
    /// cargo test real_terminal -- --ignored
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn real_terminal() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join("deskit ssm test");
        std::fs::create_dir_all(&dir).unwrap();
        let result = dir.join("result.txt");
        let _ = std::fs::remove_file(&result);
        let write = |name: &str, text: &str| {
            std::fs::write(dir.join(name), text).unwrap();
            std::fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        write("aws", &format!("#!/bin/bash\n[ -t 0 ] && t=tty\necho \"$t $* $AWS_ACCESS_KEY_ID\" > {}\n", shell_quote(&result.to_string_lossy())));
        let args = session_args("i-12345678", "ap-northeast-1", None);
        let path_line = "export PATH=\"$PATH:/opt/homebrew/bin:/usr/local/bin\"\n";
        let script = mac_script(&launch("テスト", args, Some(&session(60)), None));
        assert!(script.contains(path_line));
        let fake = format!("export PATH={}:/usr/bin:/bin\n", shell_quote(&dir.to_string_lossy()));
        write("connect.command", &script.replace(path_line, &fake));
        let opened = std::process::Command::new("/usr/bin/open").args(["-a", "Terminal"]).arg(dir.join("connect.command")).status();
        assert!(opened.unwrap().success());
        for _ in 0..40 {
            std::thread::sleep(Duration::from_millis(500));
            if result.exists() {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(
            std::fs::read_to_string(&result).unwrap().trim(),
            "tty ssm start-session --target i-12345678 --region ap-northeast-1 ASIAX"
        );
        assert!(!dir.join("connect.command").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
