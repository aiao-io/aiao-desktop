use serde_json::{json, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tauri::{Manager, State};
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

type Service = Mutex<Option<Server>>;
const LOST: &str = "本机服务没有响应，请重新启动。";

impl Server {
    fn launch(runtime: &Path) -> Result<Self, &'static str> {
        let mut child = Command::new(runtime.join("node"))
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
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| "无法启动内置运行时，请重新安装 Aiao Gateway。")?;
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
    service: &Service,
    request: Value,
) -> Result<Value, &'static str> {
    let mut slot = service.lock().await;
    let action = request["action"].as_str().ok_or("无效操作。")?;
    match action {
        "stop" => {
            if let Some(server) = slot.take() {
                server.stop().await;
            }
            return Ok(json!({}));
        }
        "start" | "auth" if slot.is_none() => *slot = Some(Server::launch(runtime)?),
        "start" => return Err("服务已经启动。"),
        "status" if slot.is_none() => return Ok(json!({})),
        "status" | "issue" | "revoke" => (),
        _ => return Err("无效操作。"),
    }
    let server = slot.as_mut().ok_or("请先启动服务。")?;
    let response = timeout(Duration::from_secs(15), server.request(&request))
        .await
        .unwrap_or(Err(LOST));
    if action == "auth"
        || response
            .as_ref()
            .map_or(true, |reply| reply.get("error").is_some())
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
    request: Value,
) -> Result<Value, &'static str> {
    let resources = app.path().resource_dir().map_err(|_| "找不到内置服务。")?;
    dispatch(&resources.join("runtime"), &service, request).await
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
        .invoke_handler(tauri::generate_handler![gateway, choose_projects])
        .build(tauri::generate_context!())
        .expect("launch Aiao Gateway")
        .run(|app, event| {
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
        let service = Service::default();
        let call = |action: &str| {
            tauri::async_runtime::block_on(dispatch(&path, &service, json!({"action":action})))
        };
        assert!(call("auth").is_ok());
        assert!(call("issue").is_err());
        assert!(call("unexpected").is_err());
        assert_eq!(call("status").unwrap(), json!({}));
        assert_eq!(call("start").unwrap(), json!({"paired":false}));
        assert!(call("start").is_err());
        assert!(call("revoke").is_ok());
        assert!(call("stop").is_ok());
        assert!(call("stop").is_ok());
        fs::write(&script, "echo invalid").unwrap();
        assert_eq!(call("start"), Err(LOST));
        assert_eq!(call("status").unwrap(), json!({}));
        fs::write(&script, "echo '{\"error\":\"invalid\"}'").unwrap();
        assert!(call("start").unwrap().get("error").is_some());
        assert_eq!(call("status").unwrap(), json!({}));
        fs::remove_dir_all(path).unwrap();
    }
}
