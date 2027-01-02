mod runtime;
use runtime::Runtime;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering::Relaxed},
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager, State, Url,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdout, Command},
    sync::Mutex,
    time::timeout,
};

struct Server {
    child: Child,
    replies: Lines<BufReader<ChildStdout>>,
}

#[derive(Default)]
struct Prepared {
    runtime: Mutex<Option<Runtime>>,
    /// 下载可能要几分钟，只挡住另一次准备，不挡住查状态和停止共享。
    busy: Mutex<()>,
    /// 界面用的是英文还是中文，菜单栏跟它一致；准备运行环境和换语言时由界面告诉。
    english: AtomicBool,
}
type Service = Mutex<Option<Server>>;
type ProviderOffer = std::sync::Mutex<Option<String>>;
const LOST: &str = "本机服务没有响应，请重新启动。";
const SHOW: &str = "show";

/// 网络那头正在用这台 Mac 时，菜单栏里的一项提示：显示什么，以及点「停止」时做什么。
struct Sharing {
    notice: fn(&Value, bool) -> Option<(&'static str, String)>,
    off: fn() -> Value,
    /// 中文和英文。
    stop: [&'static str; 2],
}
const SHARINGS: [Sharing; 2] = [
    Sharing {
        notice: screen_notice,
        off: || json!({"action":"screen_off"}),
        stop: ["停止并关闭远程窗口", "Stop and Turn Off Remote Window"],
    },
    Sharing {
        notice: terminal_notice,
        off: || json!({"action":"terminal_change","enabled":false}),
        stop: ["结束并关闭远程终端", "End and Turn Off Remote Terminal"],
    },
];

/// 菜单栏提示：有桌面正在用终端时才显示。只是开着不显示：开关会记住，一直显示等于没有提示。
fn terminal_notice(status: &Value, english: bool) -> Option<(&'static str, String)> {
    let terminal = status.get("terminal")?;
    if terminal["active"] != true {
        return None;
    }
    let origin = desktop_name(status["pairedOrigin"].as_str().unwrap_or_default(), english);
    Some(match (terminal["scope"] == "mac", english) {
        (true, false) => (
            "终端正在使用",
            format!("{origin} 正在使用终端，可以用整台 Mac"),
        ),
        (false, false) => (
            "终端正在使用",
            format!("{origin} 正在使用终端，只限共享的文件夹"),
        ),
        (true, true) => (
            "Terminal in use",
            format!("{origin} is using the terminal with access to the whole Mac"),
        ),
        (false, true) => (
            "Terminal in use",
            format!("{origin} is using the terminal with shared folders only"),
        ),
    })
}

/// 连着的是哪个桌面：网页版显示它的来源，Mac 安装版没有网址，显示名字。与界面的 `desktopName` 一致。
fn desktop_name(origin: &str, english: bool) -> &str {
    match (origin, english) {
        ("tauri://localhost", false) => "Aiao Desktop 安装版",
        ("tauri://localhost", true) => "Aiao Desktop app",
        _ => origin,
    }
}

/// 菜单栏提示：远程窗口开启期间一直显示，写明正在被谁查看；没有开启时不显示。
fn screen_notice(status: &Value, english: bool) -> Option<(&'static str, String)> {
    let screen = status.get("screen")?;
    if screen["enabled"] != true {
        return None;
    }
    let control = screen["mode"] == "control";
    let viewer = &screen["viewer"];
    let origin = viewer["origin"]
        .as_str()
        .map(|origin| desktop_name(origin, english));
    let watched = origin.zip(viewer["app"].as_str());
    Some(match (watched, control, english) {
        (Some((origin, app)), true, false) => (
            "正在被操作",
            format!("{origin} 正在查看并可操作「{app}」的窗口"),
        ),
        (Some((origin, app)), true, true) => (
            "Being controlled",
            format!("{origin} is viewing and can control “{app}”"),
        ),
        (Some((origin, app)), false, false) => {
            ("正在被查看", format!("{origin} 正在查看「{app}」的窗口"))
        }
        (Some((origin, app)), false, true) => {
            ("Being viewed", format!("{origin} is viewing “{app}”"))
        }
        (None, _, false) => ("远程窗口已开启", "现在没有人在查看".into()),
        (None, _, true) => ("Remote Window on", "No one is viewing now".into()),
    })
}

/// 本人在设置里选的界面语言，由服务写在 `mica.json` 里（`settings.mts`）；没选过或读不到就跟随系统。
/// 界面在运行环境备好之前就要用，那时还问不到服务。
fn saved_language(home: &Path) -> &'static str {
    let saved = std::fs::read(home.join(".aiao-gateway/mica.json"))
        .ok()
        .and_then(|text| serde_json::from_slice::<Value>(&text).ok());
    match saved.as_ref().and_then(|all| all["language"].as_str()) {
        Some("zh") => "zh",
        Some("en") => "en",
        _ => "system",
    }
}

fn provider_base(url: &Url) -> Option<String> {
    if url.scheme() != "aiao-mica"
        || url.authority() != "configure"
        || !url.path().is_empty()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut params = url.query_pairs();
    let (key, value) = params.next()?;
    if key != "base" || params.next().is_some() || value.len() > 2048 {
        return None;
    }
    let base = Url::parse(&value).ok()?;
    let local = base.scheme() == "http"
        && matches!(base.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if (base.scheme() != "https" && !local)
        || !base.username().is_empty()
        || base.password().is_some()
        || base.query().is_some()
        || base.fragment().is_some()
    {
        return None;
    }
    Some(base.as_str().trim_end_matches('/').to_owned())
}

/// 应用包里与宿主放在一起的程序；开发时直接运行的没有。
fn bundled(name: &str) -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .map(|path| path.with_file_name(name))
        .filter(|path| path.is_file())
}

impl Server {
    fn launch(runtime: &Path, tools: &Runtime) -> Result<Self, &'static str> {
        let mut command = Command::new(&tools.node);
        command
            .arg(runtime.join("native.mjs"))
            .current_dir(runtime)
            .env_clear()
            .env(
                "HOME",
                std::env::var_os("HOME").ok_or("无法定位用户主目录。")?,
            )
            .env(
                "PATH",
                "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Some(path) = &tools.claude {
            command.env("MICA_CLAUDE_PATH", path);
        }
        for (name, file) in [
            ("MICA_SCREEN_PATH", "mica-screen"),
            ("MICA_SHELL_PATH", "mica-shell"),
        ] {
            if let Some(path) = bundled(file) {
                command.env(name, path);
            }
        }
        // 整台 Mac 的终端要能用本人登录时的 SSH 密钥代理。
        if let Some(agent) = std::env::var_os("SSH_AUTH_SOCK") {
            command.env("SSH_AUTH_SOCK", agent);
        }
        let mut child = command
            .spawn()
            .map_err(|_| "无法启动运行环境，请重新打开 Mica。")?;
        let replies = BufReader::new(child.stdout.take().ok_or(LOST)?).lines();
        Ok(Self { child, replies })
    }

    async fn request(&mut self, request: &Value) -> Result<Value, &'static str> {
        let mut line = request.to_string();
        line.push('\n');
        self.child
            .stdin
            .as_mut()
            .ok_or(LOST)?
            .write_all(line.as_bytes())
            .await
            .map_err(|_| LOST)?;
        let reply = self
            .replies
            .next_line()
            .await
            .map_err(|_| LOST)?
            .ok_or(LOST)?;
        serde_json::from_str(&reply).map_err(|_| LOST)
    }

    async fn stop(mut self) {
        self.child.stdin.take();
        // 正在用的终端要先结束命令、卸掉临时主目录的卷，电脑忙时要几秒；强行结束会把它留到下次启动。
        if timeout(Duration::from_secs(10), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.kill().await;
        }
    }
}

async fn dispatch(
    runtime: &Path,
    tools: &Runtime,
    service: &Service,
    request: Value,
) -> Result<Value, &'static str> {
    let action = request["action"].as_str().ok_or("无效操作。")?;
    if tools.claude.is_none()
        && (matches!(action, "auth" | "models" | "test_model")
            || (action == "start" && request["coding"].as_bool() != Some(false)))
    {
        return Err("请先准备 Claude 编码运行环境。");
    }
    // 检测登录、用还没启用的凭据检查模型：另起一个进程办完就结束，不占用正在运行的服务。
    if action == "auth" || (matches!(action, "models" | "test_model") && !request["auth"].is_null())
    {
        let mut server = Server::launch(runtime, tools)?;
        let response = timeout(Duration::from_secs(45), server.request(&request)).await;
        server.stop().await;
        return response.unwrap_or(Err(LOST));
    }
    let mut slot = service.lock().await;
    // 看设置、换配对码、换语言、管理共享的文件夹和应用都不需要先启动服务：没有启动时同样临时起一个进程。
    let temporary = slot.is_none()
        && matches!(
            action,
            "settings"
                | "replace_code"
                | "language"
                | "folder_add"
                | "folder_change"
                | "folder_remove"
                | "folder_check"
                | "folder_permission"
                | "webdav_change"
                | "terminal_change"
                | "lan_check"
                | "external_change"
                | "external_address"
                | "app_add"
                | "app_remove"
                | "app_choices"
                | "app_icons"
                | "screen_check"
                | "screen_permission"
        );
    match action {
        "stop" => {
            if let Some(server) = slot.take() {
                server.stop().await;
            }
            return Ok(json!({}));
        }
        "start" if slot.is_some() => return Err("服务已经启动。"),
        "status" if slot.is_none() => return Ok(json!({})),
        _ if temporary || action == "start" => *slot = Some(Server::launch(runtime, tools)?),
        "status" | "settings" | "models" | "test_model" | "model_result" | "replace_code"
        | "language" | "folder_add" | "folder_change" | "folder_remove" | "folder_check"
        | "folder_permission" | "webdav_change" | "terminal_change" | "lan_check"
        | "external_change" | "external_address" | "external_check" | "app_add" | "app_remove"
        | "app_choices" | "app_icons" | "screen_check" | "screen_permission" | "screen_on"
        | "screen_off" => (),
        _ => return Err("无效操作。"),
    }
    let server = slot.as_mut().ok_or("请先启动服务。")?;
    let response = timeout(Duration::from_secs(15), server.request(&request))
        .await
        .unwrap_or(Err(LOST));
    // 操作被拒绝时服务照常运行，不能因此断开已有的配对；只有没启动成功和没有回应才结束进程。
    let failed = match &response {
        Ok(reply) => action == "start" && reply.get("error").is_some(),
        Err(_) => true,
    };
    if temporary || failed {
        if let Some(server) = slot.take() {
            server.stop().await;
        }
    }
    response
}

#[tauri::command]
async fn gateway(
    app: tauri::AppHandle,
    service: State<'_, Service>,
    prepared: State<'_, Prepared>,
    request: Value,
) -> Result<Value, &'static str> {
    if let Some(english) = request["english"].as_bool() {
        prepared.english.store(english, Relaxed);
    }
    if request["action"] == "about" {
        let home = app.path().home_dir().map_err(|_| "找不到用户目录。")?;
        return Ok(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "language": saved_language(&home),
        }));
    }
    if request["action"] == "provider" {
        let offer = app.state::<ProviderOffer>();
        let base = offer.lock().map_err(|_| LOST)?.take();
        return Ok(json!(base));
    }
    let resources = app.path().resource_dir().map_err(|_| "找不到内置服务。")?;
    let root = resources.join("runtime");
    if request["action"] == "prepare" {
        let _busy = prepared.busy.lock().await;
        let home = app.path().home_dir().map_err(|_| "找不到用户目录。")?;
        let cache = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "找不到数据目录。")?
            .join("runtime");
        let coding = request["coding"].as_bool().unwrap_or(true);
        let (runtime, mut sources) = runtime::prepare(&root, &home, &cache, coding, |progress| {
            let _ = app.emit_to("main", "runtime-progress", progress);
        })
        .await?;
        sources["screenAvailable"] = json!(bundled("mica-screen").is_some());
        *prepared.runtime.lock().await = Some(runtime);
        return Ok(sources);
    }
    let tools = prepared.runtime.lock().await.clone();
    let tools = tools.ok_or("运行环境尚未就绪。")?;
    dispatch(&root, &tools, &service, request).await
}

/// 菜单栏提示直接问服务，不经界面：界面在后台时网页计时器会变慢，提示不能跟着变慢。
/// 出错时只结束进程、不收走服务，留给界面下一次查询去报告，否则界面会不声不响地回到启动页。
async fn quiet(service: &Service, request: Value) -> Option<Value> {
    let mut slot = service.lock().await;
    let server = slot.as_mut()?;
    let reply = timeout(Duration::from_secs(15), server.request(&request)).await;
    if let Ok(Ok(reply)) = reply {
        return Some(reply);
    }
    let _ = server.child.start_kill();
    None
}

/// 关闭窗口只是收起来，服务和配对照常；点程序坞图标、菜单栏或外部链接都会再打开它。
fn show_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// 从菜单栏停止时没有界面在等回答：没停下来，或停了却没能记住，都要打开窗口告诉本人。
fn problem(reply: Option<&Value>) -> Option<&str> {
    reply.map_or(Some(LOST), |reply| reply["error"].as_str())
}

/// 菜单栏里的一项提示；返回的函数按最新状态显示、改写或收起它。
fn indicator(
    app: &tauri::App,
    sharing: &'static Sharing,
) -> tauri::Result<impl FnMut(Option<&Value>, bool) + Send + 'static> {
    let detail = MenuItem::new(app, "", false, None::<&str>)?;
    let show = MenuItem::with_id(app, SHOW, "", true, None::<&str>)?;
    let stop = MenuItem::new(app, "", true, None::<&str>)?;
    let off = stop.id().clone();
    let tray = TrayIconBuilder::new()
        .menu(&Menu::with_items(app, &[&detail, &show, &stop])?)
        .on_menu_event(move |app, event| {
            if *event.id() == off {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let reply = quiet(&app.state::<Service>(), (sharing.off)()).await;
                    if let Some(problem) = problem(reply.as_ref()) {
                        let _ = app.emit_to("main", "problem", problem);
                        show_window(&app);
                    }
                });
            }
        })
        .build(app)?;
    tray.set_visible(false)?;
    let mut shown = None;
    Ok(move |status: Option<&Value>, english: bool| {
        let notice = status.and_then(|status| (sharing.notice)(status, english));
        if notice == shown {
            return;
        }
        if let Some((title, text)) = &notice {
            let _ = tray.set_title(Some(title));
            let _ = detail.set_text(text);
            let _ = show.set_text(if english { "Open Mica" } else { "打开 Mica" });
            let _ = stop.set_text(sharing.stop[usize::from(english)]);
        }
        let _ = tray.set_visible(notice.is_some());
        shown = notice;
    })
}

fn watch_sharing(app: &tauri::App) -> tauri::Result<()> {
    let mut indicators = SHARINGS
        .iter()
        .map(|sharing| indicator(app, sharing))
        .collect::<tauri::Result<Vec<_>>>()?;
    app.on_menu_event(|app, event| {
        if event.id() == SHOW {
            show_window(app);
        }
    });
    let app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let english = app.state::<Prepared>().english.load(Relaxed);
            let status = quiet(&app.state::<Service>(), json!({"action":"status"})).await;
            for update in &mut indicators {
                update(status.as_ref(), english);
            }
        }
    });
    Ok(())
}

#[tauri::command]
async fn choose_projects() -> Option<String> {
    let folder = rfd::AsyncFileDialog::new()
        .set_title("选择授权的 Git 项目目录")
        .pick_folder()
        .await?;
    folder.path().to_str().map(str::to_owned)
}

/// 从访达选要共享的应用；是不是能共享的应用由服务判断。
#[tauri::command]
async fn choose_apps(title: String) -> Vec<String> {
    let files = rfd::AsyncFileDialog::new()
        .set_title(title)
        .set_directory("/Applications")
        .add_filter("app", &["app"])
        .pick_files()
        .await;
    paths(files)
}

/// 选要共享的文件夹；是不是能共享的位置由服务判断。
#[tauri::command]
async fn choose_folders(title: String) -> Vec<String> {
    let folders = rfd::AsyncFileDialog::new()
        .set_title(title)
        .pick_folders()
        .await;
    paths(folders)
}

/// 选证书或私钥；内容合不合格由服务判断。
#[tauri::command]
async fn choose_file(title: String) -> Option<String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title(title)
        .pick_file()
        .await?;
    file.path().to_str().map(str::to_owned)
}

fn paths(picked: Option<Vec<rfd::FileHandle>>) -> Vec<String> {
    picked
        .unwrap_or_default()
        .iter()
        .filter_map(|item| item.path().to_str().map(str::to_owned))
        .collect()
}

fn main() {
    tauri::Builder::default()
        .manage(Service::default())
        .manage(Prepared::default())
        .manage(ProviderOffer::default())
        .invoke_handler(tauri::generate_handler![
            gateway,
            choose_projects,
            choose_apps,
            choose_folders,
            choose_file
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(|app| Ok(watch_sharing(app)?))
        .build(tauri::generate_context!())
        .expect("launch Mica")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { ref urls } = event {
                if let Some(base) = urls.iter().find_map(provider_base) {
                    let offer = app.state::<ProviderOffer>();
                    *offer.lock().expect("provider offer") = Some(base);
                    let _ = app.emit_to("main", "provider-offer", ());
                    show_window(app);
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_window(app);
            }
            if let tauri::RunEvent::Exit = event {
                let service = app.state::<Service>();
                tauri::async_runtime::block_on(async {
                    if let Some(server) = service.lock().await.take() {
                        server.stop().await;
                    }
                });
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn external_links_only_offer_a_public_model_base() {
        let read = |url: &str| provider_base(&tauri::Url::parse(url).unwrap());
        assert_eq!(
            read("aiao-mica://configure?base=https%3A%2F%2Fapi.anthropic.com"),
            Some("https://api.anthropic.com".into())
        );
        assert_eq!(
            read("aiao-mica://configure?base=http%3A%2F%2F127.0.0.1%3A4000%2Fapi%2F"),
            Some("http://127.0.0.1:4000/api".into())
        );
        for url in [
            "aiao-mica://start?base=https://example.com",
            "aiao-mica://user@configure?base=https://example.com",
            "aiao-mica://configure:8000?base=https://example.com",
            "aiao-mica://configure/start?base=https://example.com",
            "aiao-mica://configure?base=https://example.com#secret",
            "aiao-mica://configure?base=https://example.com&key=fixture",
            "aiao-mica://configure?base=https://example.com&base=https://other.test",
            "aiao-mica://configure?base=https://user:pass@example.com",
            "aiao-mica://configure?base=http://remote.test",
            "aiao-mica://configure?base=https://example.com%3Fkey%3Dfixture",
            "aiao-mica://configure?base=https://example.com%23private",
            "aiao-mica://configure?base=file:///tmp",
            "https://configure?base=https://example.com",
        ] {
            assert_eq!(read(url), None);
        }
    }

    #[test]
    fn menu_bar_names_the_viewer_only_while_sharing() {
        let off = json!({"screen":{"enabled":false,"reason":"stopped","viewer":null}});
        for english in [false, true] {
            assert_eq!(screen_notice(&json!({}), english), None);
            assert_eq!(screen_notice(&off, english), None);
        }
        let idle = json!({"screen":{"enabled":true,"viewer":null}});
        let viewer = json!({"origin":"https://desktop.aiao.io","app":"TextEdit"});
        let viewed = json!({"screen":{"enabled":true,"viewer":viewer}});
        let controlled = json!({"screen":{"enabled":true,"mode":"control","viewer":viewer}});
        for (status, english, title, detail) in [
            (&idle, false, "远程窗口已开启", "现在没有人在查看"),
            (&idle, true, "Remote Window on", "No one is viewing now"),
            (
                &viewed,
                false,
                "正在被查看",
                "https://desktop.aiao.io 正在查看「TextEdit」的窗口",
            ),
            (
                &viewed,
                true,
                "Being viewed",
                "https://desktop.aiao.io is viewing “TextEdit”",
            ),
            (
                &controlled,
                false,
                "正在被操作",
                "https://desktop.aiao.io 正在查看并可操作「TextEdit」的窗口",
            ),
            (
                &controlled,
                true,
                "Being controlled",
                "https://desktop.aiao.io is viewing and can control “TextEdit”",
            ),
        ] {
            assert_eq!(screen_notice(status, english), Some((title, detail.into())));
        }
    }

    #[test]
    fn menu_bar_names_the_installed_desktop_instead_of_its_origin() {
        let status = json!({
            "pairedOrigin": "tauri://localhost",
            "screen": {"enabled": true, "mode": "view", "viewer": {"origin": "tauri://localhost", "app": "TextEdit"}},
            "terminal": {"enabled": true, "scope": "mac", "active": true}
        });
        for (english, name) in [(false, "Aiao Desktop 安装版"), (true, "Aiao Desktop app")] {
            for (_, detail) in [
                screen_notice(&status, english),
                terminal_notice(&status, english),
            ]
            .into_iter()
            .flatten()
            {
                assert!(detail.starts_with(&format!("{name} ")), "{detail}");
            }
            assert!(screen_notice(&status, english).is_some());
            assert!(terminal_notice(&status, english).is_some());
        }
    }

    #[test]
    fn menu_bar_shows_the_terminal_only_while_in_use() {
        let status = |active: bool, scope: &str| json!({"pairedOrigin":"https://desktop.aiao.io","terminal":{"enabled":true,"scope":scope,"active":active}});
        for english in [false, true] {
            assert_eq!(terminal_notice(&json!({}), english), None);
            assert_eq!(terminal_notice(&status(false, "mac"), english), None);
        }
        for (scope, english, title, detail) in [
            (
                "mac",
                false,
                "终端正在使用",
                "https://desktop.aiao.io 正在使用终端，可以用整台 Mac",
            ),
            (
                "folders",
                false,
                "终端正在使用",
                "https://desktop.aiao.io 正在使用终端，只限共享的文件夹",
            ),
            (
                "mac",
                true,
                "Terminal in use",
                "https://desktop.aiao.io is using the terminal with access to the whole Mac",
            ),
            (
                "folders",
                true,
                "Terminal in use",
                "https://desktop.aiao.io is using the terminal with shared folders only",
            ),
        ] {
            assert_eq!(
                terminal_notice(&status(true, scope), english),
                Some((title, detail.into()))
            );
        }
    }

    #[test]
    fn stopping_from_the_menu_bar_reports_what_went_wrong() {
        assert_eq!(problem(None), Some(LOST));
        assert_eq!(problem(Some(&json!({"terminal":{"enabled":false}}))), None);
        let unsaved = json!({"terminal":{"enabled":false},"error":"已经生效，但没能保存"});
        assert_eq!(problem(Some(&unsaved)), Some("已经生效，但没能保存"));
    }

    #[test]
    fn language_follows_the_system_until_chosen() {
        let home = std::env::temp_dir().join(format!("gateway-language-{}", std::process::id()));
        assert_eq!(saved_language(&home), "system");
        fs::create_dir_all(home.join(".aiao-gateway")).unwrap();
        for (saved, language) in [
            (r#"{"language":"en"}"#, "en"),
            (r#"{"language":"zh"}"#, "zh"),
            (r#"{"language":"system"}"#, "system"),
            (r#"{"language":"fr"}"#, "system"),
            (r#"{"code":"fixture"}"#, "system"),
            ("broken", "system"),
        ] {
            fs::write(home.join(".aiao-gateway/mica.json"), saved).unwrap();
            assert_eq!(saved_language(&home), language, "{saved}");
        }
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn service_lifetime_and_protocol_errors() {
        let path = std::env::temp_dir().join(format!("gateway-bridge-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        symlink("/bin/sh", path.join("node")).unwrap();
        let script = path.join("native.mjs");
        fs::write(
            &script,
            "while read -r request; do echo '{\"paired\":false}'; done",
        )
        .unwrap();
        let tools = Runtime {
            node: path.join("node"),
            claude: Some(path.join("claude")),
        };
        let service = Service::default();
        let call = |action: &str| {
            tauri::async_runtime::block_on(dispatch(
                &path,
                &tools,
                &service,
                json!({"action":action}),
            ))
        };
        assert!(call("auth").is_ok());
        assert!(call("models").is_err());
        for action in [
            "settings",
            "replace_code",
            "language",
            "folder_add",
            "folder_change",
            "folder_remove",
            "folder_check",
            "folder_permission",
            "webdav_change",
            "terminal_change",
            "lan_check",
            "external_change",
            "external_address",
            "app_add",
            "app_choices",
            "screen_check",
        ] {
            assert!(call(action).is_ok(), "没有启动服务时也能用：{action}");
            assert_eq!(call("status").unwrap(), json!({}));
        }
        assert!(call("model_result").is_err());
        assert!(call("screen_on").is_err());
        assert!(call("external_check").is_err());
        assert!(call("unexpected").is_err());
        assert_eq!(call("status").unwrap(), json!({}));
        assert_eq!(call("start").unwrap(), json!({"paired":false}));
        assert!(call("models").is_ok());
        assert!(call("test_model").is_ok());
        assert!(call("model_result").is_ok());
        assert!(call("start").is_err());
        assert!(call("auth").is_ok());
        assert!(call("replace_code").is_ok());
        assert!(call("stop").is_ok());
        assert!(call("stop").is_ok());
        fs::write(
            &script,
            "read -r request; echo '{}'; read -r request; echo '{\"error\":\"model\"}'; read -r request; echo '{\"paired\":true}'",
        )
        .unwrap();
        assert!(call("start").is_ok());
        assert!(call("screen_on").unwrap().get("error").is_some());
        assert_eq!(call("status").unwrap(), json!({"paired":true}));
        assert!(call("stop").is_ok());
        fs::write(&script, "read -r request; echo '{}'").unwrap();
        assert!(call("start").is_ok());
        assert_eq!(
            tauri::async_runtime::block_on(quiet(&service, json!({"action":"status"}))),
            None
        );
        assert_eq!(call("status"), Err(LOST));
        assert_eq!(call("status").unwrap(), json!({}));
        assert_eq!(
            tauri::async_runtime::block_on(quiet(&service, json!({"action":"status"}))),
            None
        );
        fs::write(&script, "echo invalid").unwrap();
        assert_eq!(call("start"), Err(LOST));
        assert_eq!(call("status").unwrap(), json!({}));
        fs::write(&script, "echo '{\"error\":\"invalid\"}'").unwrap();
        assert!(call("start").unwrap().get("error").is_some());
        assert_eq!(call("status").unwrap(), json!({}));
        fs::remove_dir_all(path).unwrap();
    }
}
