//! Mica 的两个原生依赖分别选择：受信的本机版本 → 已校验缓存 → 固定归档（官方源或镜像，摘要相同才用）。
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
const NETWORK: &str = "下载未完成，官方源和镜像都没有下完。请检查网络后重试。";
const INVALID: &str = "运行环境校验失败，未使用下载的文件。请重试。";
const MANIFEST: &str = "安装清单无效，请重新安装 Mica。";

const CURL: &str = "/usr/bin/curl";
/// 每秒低于这个字节数就换下一个源。
const SLOW: u32 = 256 * 1024;

const NODE: &str = "https://nodejs.org/dist/";
const NPM: &str = "https://registry.npmjs.org/";
/// 官方源在 Cloudflare 的全球节点上，只有中国大陆明显偏慢，也只有那里有同时带这两份归档的公共镜像。
/// 新增镜像前先核对它有固定的版本、支持 Range；按官方地址的前缀替换。
const MIRRORS: [(&str, [&str; 2]); 2] = [
    (
        NODE,
        [
            "https://cdn.npmmirror.com/binaries/node/",
            "https://repo.huaweicloud.com/nodejs/",
        ],
    ),
    (
        NPM,
        [
            "https://registry.npmmirror.com/",
            "https://repo.huaweicloud.com/repository/npm/",
        ],
    ),
];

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

/// 按系统时区判断，不查询 IP 归属地。判断错了也只影响先后，慢的源会被换掉。
fn in_china(zone: &Path) -> bool {
    ["Asia/Shanghai", "Asia/Urumqi"]
        .iter()
        .any(|name| zone.ends_with(name))
}

fn sources(official: &str, china: bool) -> Vec<String> {
    let mut urls = vec![official.to_owned()];
    for (prefix, mirrors) in MIRRORS {
        if let Some(path) = official.strip_prefix(prefix) {
            urls.extend(mirrors.map(|mirror| format!("{mirror}{path}")));
        }
    }
    if china {
        urls.rotate_left(1);
    }
    urls
}

/// 从一个源下载，接着 output 里已有的部分继续。返回 NETWORK 时已下载的部分仍可用，返回 INVALID 时不可用。
async fn fetch(
    curl: &str,
    url: &str,
    slowest: u32,
    size: u64,
    output: &mut File,
    progress: &impl Fn(u64),
) -> Result<()> {
    let mut received = output.metadata().map_err(|_| DISK)?.len();
    let mut child = Command::new(curl)
        .env_clear()
        .args(["--disable", "--proto", "=https", "--fail", "--silent"])
        .args(["--location", "--max-redirs", "3"])
        .args(["--connect-timeout", "10", "--max-time", "1800"])
        .args(["--speed-time", "15", "--speed-limit", &slowest.to_string()])
        .args(["--continue-at", &received.to_string(), "--url", url])
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| NETWORK)?;
    let mut stream = child.stdout.take().ok_or(NETWORK)?;
    let mut buffer = vec![0; 65536];
    let mut reported = received;
    progress(received);
    loop {
        let n = stream.read(&mut buffer).await.map_err(|_| NETWORK)?;
        if n == 0 {
            break;
        }
        received += n as u64;
        if received > size {
            return Err(INVALID);
        }
        output.write_all(&buffer[..n]).map_err(|_| DISK)?;
        if received - reported >= 512 * 1024 {
            progress(received);
            reported = received;
        }
    }
    let finished = child.wait().await.is_ok_and(|exit| exit.success());
    if received == size {
        progress(received);
        return Ok(());
    }
    // 正常结束却不够长：有的镜像对不存在的文件返回 200 的网页。
    Err(if finished { INVALID } else { NETWORK })
}

/// 依次尝试各个源。第一轮太慢就换；都慢时再来一轮，只要还在传就等它下完。
async fn download(
    curl: &str,
    urls: &[String],
    item: &Component,
    directory: &Path,
    target: &Path,
    progress: impl Fn(&str, u64),
) -> Result<()> {
    let archive = directory.join("archive.part");
    let part = directory.join("executable.part");
    let clean = || {
        let _ = fs::remove_file(&archive);
        let _ = fs::remove_file(&part);
    };
    let attempt = async {
        clean();
        let mut output = private_file(&archive)?;
        let mut failure = NETWORK;
        for slowest in [SLOW, 1024] {
            for url in urls {
                let report = |received| progress(url, received);
                let mut result = fetch(curl, url, slowest, item.size, &mut output, &report).await;
                if result.is_ok() {
                    result = install(item, &archive, &part, target).await;
                }
                match result {
                    Err(NETWORK) => failure = NETWORK,
                    Err(INVALID) => {
                        failure = INVALID;
                        clean();
                        output = private_file(&archive)?;
                    }
                    done => return done,
                }
            }
            // 一个字节都没有收到，说明是连不上而不是慢，不必再等一轮。
            if output.metadata().map_err(|_| DISK)?.len() == 0 {
                break;
            }
        }
        Err(failure)
    };
    let result = attempt.await;
    clean();
    result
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
    urls: &[String],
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
    let component = if name == "node" {
        "Node.js"
    } else {
        "Claude Code"
    };
    let progress = |url: &str, received| {
        let host = url.split('/').nth(2);
        report(
            json!({"component": component, "host": host, "received": received, "total": item.size}),
        )
    };
    download(CURL, urls, item, &directory, &target, progress).await?;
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
    let claude = format!("{NPM}@anthropic-ai/claude-agent-sdk-darwin-");
    if !manifest.node.url.starts_with(NODE) || !manifest.claude.url.starts_with(&claude) {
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
    let china = fs::read_link("/etc/localtime").is_ok_and(|zone| in_china(&zone));
    let (node, node_source) = resolve(
        "node",
        &manifest.node,
        candidates(home, "node"),
        cache,
        &sources(&manifest.node.url, china),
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
        &sources(&manifest.claude.url, china),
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

    #[test]
    fn mirrors_come_first_only_in_mainland_china() {
        let zone = |name| in_china(&Path::new("/var/db/timezone/zoneinfo").join(name));
        assert!(zone("Asia/Shanghai") && zone("Asia/Urumqi"));
        assert!(!zone("Asia/Hong_Kong") && !zone("America/New_York"));
        let node = "https://nodejs.org/dist/v26.13.0/node.tar.xz";
        assert_eq!(
            sources(node, true),
            [
                "https://cdn.npmmirror.com/binaries/node/v26.13.0/node.tar.xz",
                "https://repo.huaweicloud.com/nodejs/v26.13.0/node.tar.xz",
                node,
            ]
        );
        let claude = "https://registry.npmjs.org/@anthropic-ai/sdk/-/sdk-1.tgz";
        assert_eq!(
            sources(claude, false),
            [
                claude,
                "https://registry.npmmirror.com/@anthropic-ai/sdk/-/sdk-1.tgz",
                "https://repo.huaweicloud.com/repository/npm/@anthropic-ai/sdk/-/sdk-1.tgz",
            ]
        );
    }

    // 用假的 curl 固定每个源的表现：slow 传 100 字节后因太慢退出，page 返回短网页，
    // forged 长度对而内容不对，down 连不上，good 从要求的位置传完。
    #[test]
    fn switching_sources_resumes_and_never_installs_other_content() {
        let root = std::env::temp_dir().join(format!("mica-switch-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("node"), vec![b'n'; 4096]).unwrap();
        let good = root.join("good");
        let packed = std::process::Command::new("/usr/bin/tar")
            .args(["-cf", "good", "node"])
            .current_dir(&root)
            .status();
        assert!(packed.unwrap().success());
        let archive = fs::read(&good).unwrap();
        let curl = root.join("curl");
        fs::write(
            &curl,
            r#"#!/bin/sh
cd "${0%/*}"
while [ "$1" != --continue-at ]; do shift; done
echo "$2 $4" >> log
rest() { /usr/bin/tail -c +"$(($1 + 1))" good; }
case $4 in
  slow) rest "$2" | /usr/bin/head -c 100; exit 28 ;;
  page) echo '<html>' ;;
  forged) rest "$2" | /usr/bin/tr n x ;;
  down) exit 7 ;;
  good) rest "$2" ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&curl, Permissions::from_mode(0o700)).unwrap();
        let item = Component {
            url: String::new(),
            member: "node".into(),
            version: "26.13.0".into(),
            size: archive.len() as u64,
            sha256: format!("{:x}", Sha256::digest(&archive)),
            executable: format!("{:x}", Sha256::digest(vec![b'n'; 4096])),
        };
        let target = root.join("installed");
        let run = |urls: &[&str]| {
            let _ = fs::remove_file(root.join("log"));
            let _ = fs::remove_file(&target);
            let urls: Vec<_> = urls.iter().map(|url| url.to_string()).collect();
            let result = tauri::async_runtime::block_on(download(
                curl.to_str().unwrap(),
                &urls,
                &item,
                &root,
                &target,
                |_, _| (),
            ));
            assert_eq!(result.is_ok(), target.exists());
            assert!(!root.join("archive.part").exists() && !root.join("executable.part").exists());
            let log = fs::read_to_string(root.join("log")).unwrap();
            (result, log.lines().collect::<Vec<_>>().join(", "))
        };
        assert_eq!(run(&["slow", "good"]), (Ok(()), "0 slow, 100 good".into()));
        assert_eq!(run(&["page", "good"]), (Ok(()), "0 page, 0 good".into()));
        assert_eq!(
            run(&["slow", "forged", "good"]),
            (Ok(()), "0 slow, 100 forged, 0 good".into())
        );
        assert_eq!(
            run(&["slow", "down"]),
            (Err(NETWORK), "0 slow, 100 down, 100 slow, 200 down".into())
        );
        assert_eq!(
            run(&["down", "down"]),
            (Err(NETWORK), "0 down, 0 down".into())
        );
        assert_eq!(run(&["forged"]), (Err(INVALID), "0 forged".into()));
        fs::remove_dir_all(root).unwrap();
    }

    // 由 installed.spec.mjs 传入只读挂载目录和空的临时 HOME。常规冒烟复用构建归档，
    // MICA_CHECK_DOWNLOADS=1 才访问真实下载源，官方源和每个镜像各完整下载一遍；
    // 两条路径都检查二次命中和本机优先级。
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
                    for url in sources(&item.url, true) {
                        let _ = fs::remove_file(&target);
                        let started = std::time::Instant::now();
                        let last = std::sync::atomic::AtomicU64::new(0);
                        let report = |progress: Value| {
                            use std::sync::atomic::Ordering::Relaxed;
                            let bytes = progress["received"].as_u64().unwrap();
                            assert!(last.swap(bytes, Relaxed) <= bytes);
                        };
                        let only = [url];
                        let (_, source) = resolve(name, &item, vec![], &cache, &only, &report)
                            .await
                            .unwrap_or_else(|error| panic!("{}: {error}", only[0]));
                        assert_eq!(source, "download");
                        assert_eq!(last.into_inner(), item.size);
                        println!("{:.1?} {}", started.elapsed(), only[0]);
                    }
                } else {
                    fs::create_dir_all(&dir).unwrap();
                    let archive = archives.join(item.url.rsplit('/').next().unwrap());
                    install(&item, &archive, &dir.join("part"), &target)
                        .await
                        .unwrap();
                }
                let no_download = |_: Value| panic!("unexpected download");
                let (path, source) = resolve(name, &item, vec![], &cache, &[], &no_download)
                    .await
                    .unwrap();
                assert_eq!(source, "cache");
                assert_eq!(path, target);
                let (_, source) = resolve(name, &item, vec![path], &cache, &[], &no_download)
                    .await
                    .unwrap();
                assert_eq!(source, "local");
            }
        });
    }
}
