mod runtime;
use runtime::Runtime;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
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

type Prepared = Mutex<Option<Runtime>>;
type Service = Mutex<Option<Server>>;
type ProviderOffer = std::sync::Mutex<Option<String>>;
const LOST: &str = "本机服务没有响应，请重新启动。";
const SCREEN_OFF: &str = "screen_off";

/// 菜单栏提示：远程窗口开启期间一直显示，写明正在被谁查看；没有开启时不显示。
fn screen_notice(status: &Value) -> Option<(&'static str, String)> {
    let screen = status.get("screen")?;
    if screen["enabled"] != true {
        return None;
    }
    let viewer = &screen["viewer"];
    Some(match (viewer["origin"].as_str(), viewer["app"].as_str()) {
        (Some(origin), Some(app)) => ("正在被查看", format!("{origin} 正在查看「{app}」的窗口")),
        _ => ("远程窗口已开启", "现在没有人在查看".into()),
    })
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

fn screen_executable() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .map(|path| path.with_file_name("mica-screen"))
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
        if let Some(path) = screen_executable() {
            command.env("MICA_SCREEN_PATH", path);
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
        if timeout(Duration::from_secs(4), self.child.wait())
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
    let mut slot = service.lock().await;
    let action = request["action"].as_str().ok_or("无效操作。")?;
    if tools.claude.is_none()
        && (matches!(action, "auth" | "models" | "test_model")
            || (action == "start" && request["coding"].as_bool() != Some(false)))
    {
        return Err("请先准备 Claude 编码运行环境。");
    }
    let screen = matches!(
        action,
        "screen_apps" | "screen_on" | "screen_off" | "screen_permission"
    );
    // 这些操作被拒绝时服务照常运行，不能因此断开已有的配对。
    let diagnostic = screen || matches!(action, "models" | "test_model" | "model_result");
    let temporary = slot.is_none() && matches!(action, "models" | "test_model");
    match action {
        "stop" => {
            if let Some(server) = slot.take() {
                server.stop().await;
            }
            return Ok(json!({}));
        }
        "start" | "auth" | "models" | "test_model" if slot.is_none() => {
            *slot = Some(Server::launch(runtime, tools)?)
        }
        "start" => return Err("服务已经启动。"),
        "status" if slot.is_none() => return Ok(json!({})),
        "status" | "issue" | "revoke" | "models" | "test_model" | "model_result" => (),
        _ if screen => (),
        _ => return Err("无效操作。"),
    }
    let server = slot.as_mut().ok_or("请先启动服务。")?;
    let seconds = if temporary { 45 } else { 15 };
    let response = timeout(Duration::from_secs(seconds), server.request(&request))
        .await
        .unwrap_or(Err(LOST));
    if temporary
        || action == "auth"
        || response
            .as_ref()
            .map_or(true, |reply| !diagnostic && reply.get("error").is_some())
    {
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
    if request["action"] == "provider" {
        let offer = app.state::<ProviderOffer>();
        let base = offer.lock().map_err(|_| LOST)?.take();
        return Ok(json!(base));
    }
    let resources = app.path().resource_dir().map_err(|_| "找不到内置服务。")?;
    let root = resources.join("runtime");
    let mut tools = prepared.lock().await;
    if request["action"] == "prepare" {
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
        sources["screenAvailable"] = json!(screen_executable().is_some());
        *tools = Some(runtime);
        return Ok(sources);
    }
    dispatch(
        &root,
        tools.as_ref().ok_or("运行环境尚未就绪。")?,
        &service,
        request,
    )
    .await
}

/// 菜单栏提示直接问服务，不经界面：界面在后台时网页计时器会变慢，提示不能跟着变慢。
/// 出错时只结束进程、不收走服务，留给界面下一次查询去报告，否则界面会不声不响地回到启动页。
async fn quiet(service: &Service, action: &str) -> Option<Value> {
    let mut slot = service.lock().await;
    let server = slot.as_mut()?;
    let request = json!({ "action": action });
    let reply = timeout(Duration::from_secs(15), server.request(&request)).await;
    if let Ok(Ok(reply)) = reply {
        return Some(reply);
    }
    let _ = server.child.start_kill();
    None
}

fn watch_screen(app: &tauri::App) -> tauri::Result<()> {
    let viewer = MenuItem::new(app, "", false, None::<&str>)?;
    let stop = MenuItem::with_id(app, SCREEN_OFF, "停止并关闭远程窗口", true, None::<&str>)?;
    let tray = TrayIconBuilder::new()
        .menu(&Menu::with_items(app, &[&viewer, &stop])?)
        .on_menu_event(|app, event| {
            if event.id() == SCREEN_OFF {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    quiet(&app.state::<Service>(), SCREEN_OFF).await
                });
            }
        })
        .build(app)?;
    tray.set_visible(false)?;
    let app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let mut shown = None;
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let notice = quiet(&app.state::<Service>(), "status")
                .await
                .as_ref()
                .and_then(screen_notice);
            if notice == shown {
                continue;
            }
            if let Some((title, detail)) = &notice {
                let _ = tray.set_title(Some(title));
                let _ = viewer.set_text(detail);
            }
            let _ = tray.set_visible(notice.is_some());
            shown = notice;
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

fn main() {
    tauri::Builder::default()
        .manage(Service::default())
        .manage(Prepared::default())
        .manage(ProviderOffer::default())
        .invoke_handler(tauri::generate_handler![gateway, choose_projects])
        .setup(|app| Ok(watch_screen(app)?))
        .build(tauri::generate_context!())
        .expect("launch Mica")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { ref urls } = event {
                if let Some(base) = urls.iter().find_map(provider_base) {
                    let offer = app.state::<ProviderOffer>();
                    *offer.lock().expect("provider offer") = Some(base);
                    let _ = app.emit_to("main", "provider-offer", ());
                }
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
        assert_eq!(screen_notice(&json!({})), None);
        assert_eq!(
            screen_notice(&json!({"screen":{"enabled":false,"reason":"expired","viewer":null}})),
            None
        );
        assert_eq!(
            screen_notice(&json!({"screen":{"enabled":true,"viewer":null}})),
            Some(("远程窗口已开启", "现在没有人在查看".into()))
        );
        assert_eq!(
            screen_notice(
                &json!({"screen":{"enabled":true,"viewer":{"origin":"https://desktop.aiao.io","app":"文本编辑"}}})
            ),
            Some((
                "正在被查看",
                "https://desktop.aiao.io 正在查看「文本编辑」的窗口".into()
            ))
        );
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
        assert!(call("models").is_ok());
        assert!(call("test_model").is_ok());
        assert!(call("model_result").is_err());
        assert!(call("issue").is_err());
        assert!(call("screen_on").is_err());
        assert!(call("unexpected").is_err());
        assert_eq!(call("status").unwrap(), json!({}));
        assert_eq!(call("start").unwrap(), json!({"paired":false}));
        assert!(call("models").is_ok());
        assert!(call("test_model").is_ok());
        assert!(call("model_result").is_ok());
        assert!(call("start").is_err());
        assert!(call("revoke").is_ok());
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
            tauri::async_runtime::block_on(quiet(&service, "status")),
            None
        );
        assert_eq!(call("status"), Err(LOST));
        assert_eq!(call("status").unwrap(), json!({}));
        assert_eq!(
            tauri::async_runtime::block_on(quiet(&service, "status")),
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
