//! Mica 的两个原生依赖分别选择：受信的本机版本 → 已校验缓存 → 官方固定归档。
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions, Permissions},
    io::{self, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

const DISK: &str = "无法写入运行环境，请检查磁盘空间和目录权限。";
const NETWORK: &str = "下载未完成，请检查网络是否能访问 nodejs.org 和 registry.npmjs.org。";
const INVALID: &str = "运行环境校验失败，未使用下载的文件。请重试。";
const MANIFEST: &str = "安装清单无效，请重新安装 Mica。";

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
struct Manifest {
    node: Component,
    claude: Component,
}

#[derive(Deserialize)]
struct Component {
    version: String,
    url: String,
    member: String,
    size: u64,
    sha256: String,
    executable: String,
}

pub struct Runtime {
    pub node: PathBuf,
    pub claude: Option<PathBuf>,
}

fn version(value: &str) -> Option<[u32; 3]> {
    let mut pieces = value.split('.');
    let numbers = [
        pieces.next()?.parse().ok()?,
        pieces.next()?.parse().ok()?,
        pieces.next()?.parse().ok()?,
    ];
    pieces.next().is_none().then_some(numbers)
}

fn compatible(name: &str, pinned: &str, output: &str) -> bool {
    let actual = output
        .trim()
        .trim_start_matches('v')
        .trim_end_matches(" (Claude Code)");
    let (Some(actual), Some(pinned)) = (version(actual), version(pinned)) else {
        return false;
    };
    match name {
        "node" => actual[0] == pinned[0],
        "claude" => actual[..2] == pinned[..2] && actual >= pinned,
        _ => false,
    }
}

// Finder 启动时没有交互式 shell 的 PATH。只查固定目录，不加载 shell 配置或执行 shim。
fn candidates(home: &Path, name: &str) -> Vec<PathBuf> {
    let mut paths = vec![
        home.join(".local/bin").join(name),
        Path::new("/opt/homebrew/bin").join(name),
        Path::new("/usr/local/bin").join(name),
    ];
    if name == "node" {
        for root in [".nvm/versions/node", ".volta/tools/image/node"] {
            let Ok(entries) = fs::read_dir(home.join(root)) else {
                continue;
            };
            let mut versions: Vec<_> = entries
                .flatten()
                .filter_map(|entry| {
                    let number = version(entry.file_name().to_str()?.trim_start_matches('v'))?;
                    Some((number, entry.path().join("bin/node")))
                })
                .collect();
            versions.sort_unstable();
            paths.extend(versions.into_iter().rev().map(|(_, path)| path));
        }
    }
    paths
}

async fn local(name: &str, pinned: &str, candidate: &Path) -> Option<PathBuf> {
    let path = candidate.canonicalize().ok()?;
    if !path.is_file() {
        return None;
    }
    // 在执行 --version 之前验证发行方、程序标识和当前架构，不把凭据交给同名程序。
    let requirement = match name {
        "node" => {
            r#"-R=anchor apple generic and identifier "node" and certificate leaf[subject.OU] = "HX7739G8FX""#
        }
        "claude" => {
            r#"-R=anchor apple generic and identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW""#
        }
        _ => return None,
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x86_64"
    };
    let signed = Command::new("/usr/bin/codesign")
        .env_clear()
        .args(["--verify", "--strict", "--arch", arch, requirement])
        .arg(&path)
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    if !signed.status.success() {
        return None;
    }
    let result = Command::new(&path)
        .env_clear()
        .current_dir("/")
        .arg("--version")
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    (result.status.success() && compatible(name, pinned, std::str::from_utf8(&result.stdout).ok()?))
        .then_some(path)
}

fn matches_hash(path: &Path, expected: &str) -> bool {
    if !path.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
        return false;
    }
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut digest = Sha256::new();
    io::copy(&mut file, &mut digest).is_ok() && format!("{:x}", digest.finalize()) == expected
}

fn private_file(path: &Path) -> Result<File> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|_| DISK)
}

async fn download(item: &Component, archive: &Path, progress: impl Fn(u64)) -> Result<()> {
    let mut output = private_file(archive)?;
    let mut curl = Command::new("/usr/bin/curl")
        .env_clear()
        .args([
            "--disable",
            "--proto",
            "=https",
            "--fail",
            "--silent",
            "--connect-timeout",
            "20",
            "--speed-limit",
            "1024",
            "--speed-time",
            "45",
            "--max-time",
            "1800",
            "--url",
            &item.url,
        ])
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| NETWORK)?;
    let mut stream = curl.stdout.take().ok_or(NETWORK)?;
    let mut buffer = vec![0; 65536];
    let mut received = 0;
    let mut reported = 0;
    progress(0);
    loop {
        let n = stream.read(&mut buffer).await.map_err(|_| NETWORK)?;
        if n == 0 {
            break;
        }
        received += n as u64;
        if received > item.size {
            return Err(INVALID);
        }
        output.write_all(&buffer[..n]).map_err(|_| DISK)?;
        if received - reported >= 512 * 1024 {
            progress(received);
            reported = received;
        }
    }
    if !curl.wait().await.is_ok_and(|exit| exit.success()) || received != item.size {
        return Err(NETWORK);
    }
    progress(received);
    Ok(())
}

async fn install(item: &Component, archive: &Path, part: &Path, target: &Path) -> Result<()> {
    if !matches_hash(archive, &item.sha256) {
        return Err(INVALID);
    }
    // 不解开目录、软链接或归档权限；只接收指定成员的内容。
    let exit = Command::new("/usr/bin/tar")
        .env_clear()
        .arg("-xOf")
        .arg(archive)
        .arg(&item.member)
        .kill_on_drop(true)
        .stdout(private_file(part)?)
        .stderr(Stdio::null())
        .status()
        .await
        .map_err(|_| DISK)?;
    if !exit.success() || !matches_hash(part, &item.executable) {
        return Err(INVALID);
    }
    fs::set_permissions(part, Permissions::from_mode(0o700)).map_err(|_| DISK)?;
    fs::rename(part, target).map_err(|_| DISK)
}

async fn resolve(
    name: &str,
    item: &Component,
    paths: Vec<PathBuf>,
    cache: &Path,
    report: &impl Fn(Value),
) -> Result<(PathBuf, &'static str)> {
    for candidate in paths {
        if let Ok(Some(path)) = timeout(
            Duration::from_secs(10),
            local(name, &item.version, &candidate),
        )
        .await
        {
            return Ok((path, "local"));
        }
    }
    let directory = cache.join(&item.executable);
    let target = directory.join(name);
    fs::create_dir_all(&directory).map_err(|_| DISK)?;
    let lock = File::open(&directory).map_err(|_| DISK)?;
    lock.try_lock()
        .map_err(|_| "另一个 Mica 窗口正在准备运行环境，请稍后重试。")?;
    if matches_hash(&target, &item.executable) {
        fs::set_permissions(&target, Permissions::from_mode(0o700)).map_err(|_| DISK)?;
        return Ok((target, "cache"));
    }
    let archive = directory.join("archive.part");
    let part = directory.join("executable.part");
    let clean = || {
        let _ = fs::remove_file(&archive);
        let _ = fs::remove_file(&part);
    };
    clean();
    let component = if name == "node" {
        "Node.js"
    } else {
        "Claude Code"
    };
    let progress = |received| {
        report(json!({"component": component, "received": received, "total": item.size}))
    };
    let result = async {
        download(item, &archive, progress).await?;
        install(item, &archive, &part, &target).await
    }
    .await;
    clean();
    result?;
    Ok((target, "download"))
}

pub async fn prepare(
    root: &Path,
    home: &Path,
    cache: &Path,
    coding: bool,
    report: impl Fn(Value),
) -> Result<(Runtime, Value)> {
    let manifest: Manifest =
        serde_json::from_slice(&fs::read(root.join("runtime.json")).map_err(|_| MANIFEST)?)
            .map_err(|_| MANIFEST)?;
    if !manifest.node.url.starts_with("https://nodejs.org/dist/")
        || !manifest
            .claude
            .url
            .starts_with("https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-")
    {
        return Err(MANIFEST);
    }
    for item in [&manifest.node, &manifest.claude] {
        if item.size == 0
            || item.executable.len() != 64
            || !item.executable.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(MANIFEST);
        }
    }
    let (node, node_source) = resolve(
        "node",
        &manifest.node,
        candidates(home, "node"),
        cache,
        &report,
    )
    .await?;
    if !coding {
        return Ok((Runtime { node, claude: None }, json!({"node": node_source})));
    }
    let (claude, claude_source) = resolve(
        "claude",
        &manifest.claude,
        candidates(home, "claude"),
        cache,
        &report,
    )
    .await?;
    Ok((
        Runtime {
            node,
            claude: Some(claude),
        },
        json!({"node": node_source, "claude": claude_source}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_compatible_stable_versions() {
        assert!(compatible("node", "26.13.0", "v26.0.0\n"));
        assert!(!compatible("node", "26.13.0", "v25.12.3"));
        assert!(!compatible("node", "26.13.0", "v26.9.0-rc.1"));
        assert!(compatible("claude", "2.1.346", "2.1.346 (Claude Code)\n"));
        assert!(compatible("claude", "2.1.346", "2.1.350 (Claude Code)"));
        for actual in ["2.1.99", "2.2.1", "2.1.346-beta", "not-a-version"] {
            assert!(!compatible("claude", "2.1.346", actual));
        }
    }

    #[test]
    fn only_regular_verified_cache_files_are_reused() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!("mica-cache-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("node");
        let other = dir.join("other");
        let expected = format!("{:x}", Sha256::digest(b"fixture"));
        fs::write(&path, "fixture").unwrap();
        assert!(matches_hash(&path, &expected));
        fs::rename(&path, &other).unwrap();
        symlink(&other, &path).unwrap();
        assert!(!matches_hash(&path, &expected));
        fs::write(&other, "changed").unwrap();
        assert!(!matches_hash(&other, &expected));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn invalid_archive_never_overwrites_a_working_executable() {
        let root = std::env::temp_dir().join(format!("mica-bad-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let archive = root.join("archive");
        let part = root.join("part");
        let target = root.join("node");
        fs::write(&target, "original").unwrap();
        fs::write(&archive, "bad").unwrap();
        let item = Component {
            url: String::new(),
            member: "bin/node".into(),
            version: "26.13.0".into(),
            size: 3,
            sha256: "other".into(),
            executable: String::new(),
        };
        assert_eq!(
            tauri::async_runtime::block_on(install(&item, &archive, &part, &target)),
            Err(INVALID)
        );
        assert!(!part.exists());
        assert_eq!(fs::read_to_string(&target).unwrap(), "original");
        fs::remove_dir_all(root).unwrap();
    }

    // 由 installed.spec.mjs 传入只读挂载目录和空的临时 HOME。常规冒烟复用构建归档，
    // MICA_CHECK_DOWNLOADS=1 才访问真实下载源；两条路径都检查二次命中和本机优先级。
    #[test]
    #[ignore = "requires mounted Mica DMG"]
    fn mounted_runtime() {
        let root = PathBuf::from(std::env::var_os("MICA_TEST_RESOURCES").unwrap());
        let cache = PathBuf::from(std::env::var_os("MICA_TEST_CACHE").unwrap());
        let archives = PathBuf::from(std::env::var_os("MICA_TEST_ARCHIVES").unwrap());
        let manifest: Manifest =
            serde_json::from_slice(&fs::read(root.join("runtime.json")).unwrap()).unwrap();
        tauri::async_runtime::block_on(async {
            for (name, item) in [("node", manifest.node), ("claude", manifest.claude)] {
                let dir = cache.join(&item.executable);
                let target = dir.join(name);
                if std::env::var("MICA_CHECK_DOWNLOADS").as_deref() == Ok("1") {
                    let last = std::sync::atomic::AtomicU64::new(0);
                    let report = |progress: Value| {
                        use std::sync::atomic::Ordering::Relaxed;
                        let bytes = progress["received"].as_u64().unwrap();
                        assert!(last.swap(bytes, Relaxed) <= bytes);
                    };
                    let (_, source) = resolve(name, &item, vec![], &cache, &report).await.unwrap();
                    assert_eq!(source, "download");
                    assert_eq!(last.into_inner(), item.size);
                } else {
                    fs::create_dir_all(&dir).unwrap();
                    let archive = archives.join(item.url.rsplit('/').next().unwrap());
                    install(&item, &archive, &dir.join("part"), &target)
                        .await
                        .unwrap();
                }
                let no_download = |_: Value| panic!("unexpected download");
                let (path, source) = resolve(name, &item, vec![], &cache, &no_download)
                    .await
                    .unwrap();
                assert_eq!(source, "cache");
                assert_eq!(path, target);
                let (_, source) = resolve(name, &item, vec![path], &cache, &no_download)
                    .await
                    .unwrap();
                assert_eq!(source, "local");
            }
        });
    }
}
