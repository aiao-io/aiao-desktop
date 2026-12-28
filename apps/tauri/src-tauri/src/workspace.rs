use crate::backup;
use crate::registry::{is_generation, Registry};
use aiao_rx_tauri::paths::{upgrade_legacy_directories, DATABASE_DIRECTORY, STORAGE_DIRECTORY};
use std::fmt::Display;
use std::fs::{self, File, Metadata, OpenOptions, TryLockError};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};

mod upgrade;

/// 数据库与文件体目录跟宿主 crate 同名：0.0.30 起是 `rx-data`、`rx-files`。
const DATABASES: &str = DATABASE_DIRECTORY;
const FILES: &str = STORAGE_DIRECTORY;
/// 目录改名之前的构建只认这两个名字。
const LEGACY_DIRECTORIES: [&str; 2] = ["rxdb-data", "rxdb-files"];
/// 只能在后面加字：已经写进用户工作区的标记要一直认得出来。
const NEWER_LAYOUT: &str = "A newer Aiao Desktop keeps this workspace in rx-data and rx-files. Open it with that version and leave this file in place.\n";

pub struct Workspace {
    pub root: PathBuf,
    pub registry: Registry,
    _lease: File,
}

impl Workspace {
    pub fn open(app_data: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&app_data)?;
        let root = app_data.canonicalize()?.join("workspace");
        ensure_directory(&root)?;
        let lease_path = root.join(".workspace-lock");
        if metadata(&lease_path)?
            .is_some_and(|entry| !entry.is_file() || entry.file_type().is_symlink())
        {
            return Err(io::Error::new(
                ErrorKind::InvalidData,
                "Invalid desktop workspace lock",
            ));
        }
        let lease = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lease_path)?;
        lease.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => io::Error::new(
                ErrorKind::WouldBlock,
                "Another Aiao Desktop instance is using this workspace",
            ),
            TryLockError::Error(error) => error,
        })?;
        // 0.0.29 及更早写下的 `rxdb-data`、`rxdb-files` 必须先改成现名，再建现名目录：
        // 先建出空的现名目录会让宿主把旧目录判成「新旧并存」而拒绝启动。
        // 平台只认目录，上次留下的标记先撤下，由 `start` 放回。
        lift_older_build_block(&root)?;
        upgrade_legacy_directories(&root).map_err(|error| io::Error::other(error.to_string()))?;
        ensure_directory(&root.join(DATABASES))?;
        ensure_directory(&root.join(FILES))?;
        remove_directory(&backup::stage_directory(&root))?;
        let registry = Registry::open(&root, &[DATABASES, FILES])?;
        Ok(Self {
            root,
            registry,
            _lease: lease,
        })
    }

    /// 启动平台宿主，成功后才拦住旧构建。宿主构造时会再升级一次目录名，旧名已被标记占住就启动不了。
    pub fn start<H, E: Display>(
        &self,
        host: impl FnOnce(PathBuf) -> Result<H, E>,
    ) -> io::Result<H> {
        let host = host(self.root.clone()).map_err(|error| io::Error::other(error.to_string()))?;
        block_older_builds(&self.root)?;
        Ok(host)
    }
}

/// 旧构建看不到 `rx-data`，会在旧名下另建一个空桌面；之后两份数据并存，新构建也不敢打开。
/// 旧名先被文件占住，旧构建就在动任何数据之前报错停下。
fn block_older_builds(root: &Path) -> io::Result<()> {
    for name in LEGACY_DIRECTORIES {
        let mut marker = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(root.join(name))?;
        marker.write_all(NEWER_LAYOUT.as_bytes())?;
        marker.sync_all()?;
    }
    Ok(())
}

fn lift_older_build_block(root: &Path) -> io::Result<()> {
    for name in LEGACY_DIRECTORIES {
        let path = root.join(name);
        if is_own_marker(&path)? {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

/// 写到一半就断电的标记也算自己的；别的文件不认，留给平台报错。
fn is_own_marker(path: &Path) -> io::Result<bool> {
    let marker = NEWER_LAYOUT.as_bytes();
    match metadata(path)? {
        Some(entry) if entry.is_file() && entry.len() <= marker.len() as u64 => {
            Ok(marker.starts_with(&fs::read(path)?))
        }
        _ => Ok(false),
    }
}

fn metadata(path: &Path) -> io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(entry) => Ok(Some(entry)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn ensure_directory(path: &Path) -> io::Result<()> {
    if existing_directory(path)? {
        return Ok(());
    }
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {
            if existing_directory(path)? {
                Ok(())
            } else {
                Err(error)
            }
        }
        Err(error) => Err(error),
    }
}

fn existing_directory(path: &Path) -> io::Result<bool> {
    match metadata(path)? {
        Some(entry) if entry.is_dir() => Ok(true),
        None => Ok(false),
        _ => Err(io::Error::new(
            ErrorKind::InvalidData,
            "A desktop storage directory is not a real directory",
        )),
    }
}

fn remove_directory(path: &Path) -> io::Result<()> {
    match metadata(path)? {
        Some(entry) if entry.is_dir() && !entry.file_type().is_symlink() => {
            fs::remove_dir_all(path)
        }
        None => Ok(()),
        _ => Err(io::Error::new(
            ErrorKind::InvalidData,
            "Refusing to remove an invalid desktop storage directory",
        )),
    }
}

fn remove_file(path: &Path) -> io::Result<()> {
    match metadata(path)? {
        Some(entry) if entry.is_file() && !entry.file_type().is_symlink() => fs::remove_file(path),
        None => Ok(()),
        _ => Err(io::Error::new(
            ErrorKind::InvalidData,
            "Refusing to remove an invalid desktop database file",
        )),
    }
}

pub fn discard_generation(root: &Path, generation: &str) -> io::Result<()> {
    if !is_generation(generation) {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "Invalid desktop restore generation",
        ));
    }
    let databases = root.join(DATABASES);
    let files = root.join(FILES);
    let has_databases = existing_directory(&databases)?;
    let has_files = existing_directory(&files)?;
    if has_databases {
        let database = format!("aiao-desktop-{generation}.sqlite");
        for suffix in ["-journal", "-wal", "-shm", ""] {
            remove_file(&databases.join(format!("{database}{suffix}")))?;
        }
    }
    if has_files {
        remove_directory(&files.join(format!("aiao-desktop-files-{generation}")))?;
    }
    Ok(())
}

pub fn erase(root: &Path) -> io::Result<()> {
    remove_directory(&root.join(DATABASES))?;
    remove_directory(&root.join(FILES))
}

/// 给用户看的路径。Windows 上 `canonicalize` 带 `\\?\` 前缀，资源管理器的地址栏不认它。
pub fn shown_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) => match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => rest.to_owned(),
        },
        None => text.into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static FIXTURE_ID: AtomicUsize = AtomicUsize::new(0);

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let id = FIXTURE_ID.fetch_add(1, Ordering::Relaxed);
            Self(std::env::temp_dir().join(format!(
                "aiao-desktop-test-{}-{now}-{id}",
                std::process::id()
            )))
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn shows_paths_the_way_a_file_manager_accepts_them() {
        for (path, shown) in [
            (r"\\?\C:\Users\me\workspace", r"C:\Users\me\workspace"),
            (r"\\?\UNC\server\share\me", r"\\server\share\me"),
            ("/Users/me/workspace", "/Users/me/workspace"),
        ] {
            assert_eq!(shown_path(Path::new(path)), shown);
        }
    }

    #[test]
    fn open_renames_directories_written_before_the_rx_rename() {
        let fixture = Fixture::new();
        let root = Workspace::open(fixture.0.clone()).unwrap().root;
        fs::write(root.join("rx-data/aiao-desktop.sqlite"), b"db").unwrap();
        fs::create_dir_all(root.join("rx-files/aiao-desktop-files")).unwrap();
        fs::write(root.join("rx-files/aiao-desktop-files/keep"), b"keep").unwrap();
        as_written_by_an_older_build(&root);

        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        assert_eq!(
            fs::read(workspace.root.join("rx-data/aiao-desktop.sqlite")).unwrap(),
            b"db"
        );
        assert_eq!(
            fs::read(workspace.root.join("rx-files/aiao-desktop-files/keep")).unwrap(),
            b"keep"
        );
        assert!(!workspace.root.join("rxdb-data").is_dir());
        assert!(!workspace.root.join("rxdb-files").is_dir());
    }

    /// 目录改名之前的构建打开工作区时，对两个目录做的就是这一步（`ed90a04` 的 `Workspace::open`）。
    fn open_with_an_older_build(root: &Path) -> io::Result<()> {
        ensure_directory(&root.join("rxdb-data"))?;
        ensure_directory(&root.join("rxdb-files"))
    }

    fn as_written_by_an_older_build(root: &Path) {
        for (current, legacy) in [("rx-data", "rxdb-data"), ("rx-files", "rxdb-files")] {
            let legacy = root.join(legacy);
            if legacy.exists() {
                fs::remove_file(&legacy).unwrap();
            }
            fs::rename(root.join(current), legacy).unwrap();
        }
    }

    /// 照应用的次序打开并启动：平台宿主构造的第一步就是再升级一次目录名。
    fn launch(app_data: &Path) -> io::Result<Workspace> {
        let workspace = Workspace::open(app_data.into())?;
        workspace.start(|root| upgrade_legacy_directories(&root))?;
        Ok(workspace)
    }

    #[test]
    fn the_platform_host_starts_on_a_new_and_on_a_reopened_workspace() {
        let fixture = Fixture::new();
        for _ in 0..2 {
            let root = launch(&fixture.0).unwrap().root;
            assert!(open_with_an_older_build(&root).is_err());
        }
    }

    #[test]
    fn a_host_that_failed_to_start_can_be_started_again() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        assert!(workspace.start(|_| Err::<(), _>("no host")).is_err());
        assert!(!workspace.root.join("rxdb-data").exists());
        drop(workspace);
        launch(&fixture.0).unwrap();
    }

    #[test]
    fn a_failed_upgrade_survives_opening_an_older_build_in_between() {
        let fixture = Fixture::new();
        let workspace = launch(&fixture.0).unwrap();
        let root = workspace.root.clone();
        let database =
            rusqlite::Connection::open(root.join(DATABASES).join("aiao-desktop.sqlite")).unwrap();
        database
            .execute_batch(
                "CREATE TABLE \"desktop$system_preference\" (key TEXT, value TEXT);
                INSERT INTO \"desktop$system_preference\" VALUES ('schema:desktop', '{\"version\":2026120502}');
                CREATE TABLE doc(body TEXT); INSERT INTO doc VALUES ('my work');",
            )
            .unwrap();
        drop(database);
        let body = root.join(FILES).join("aiao-desktop-files/blobs/original");
        fs::create_dir_all(body.parent().unwrap()).unwrap();
        fs::write(&body, "my file").unwrap();
        drop(workspace);
        as_written_by_an_older_build(&root);
        open_with_an_older_build(&root).unwrap();

        // 目标代际的文件目录已经被占住，复制到一半失败。
        let target = "001122334455";
        let workspace = launch(&fixture.0).unwrap();
        workspace
            .registry
            .set(
                "aiao-desktop:restore-pending",
                Some(r#"{"version":1,"generation":"001122334455"}"#),
            )
            .unwrap();
        let blocked = root.join(FILES).join("aiao-desktop-files-001122334455");
        fs::create_dir(&blocked).unwrap();
        assert!(workspace.stage_upgrade(None, target).is_err());
        discard_generation(&root, target).unwrap();
        drop(workspace);

        let before = fs::read(root.join("rx-data/aiao-desktop.sqlite")).unwrap();
        assert!(open_with_an_older_build(&root).is_err());
        assert!(!root.join("rxdb-data").is_dir());
        assert!(!root.join("rxdb-files").is_dir());

        let workspace = launch(&fixture.0).unwrap();
        assert_eq!(
            fs::read(root.join("rx-data/aiao-desktop.sqlite")).unwrap(),
            before
        );
        assert_eq!(fs::read_to_string(&body).unwrap(), "my file");
        assert_eq!(
            workspace.probe_upgrade(None).unwrap()["recordValue"]["version"],
            2026120502
        );
        workspace.stage_upgrade(None, target).unwrap();
    }

    #[test]
    fn an_older_build_never_starts_an_empty_desktop_beside_newer_data() {
        let fixture = Fixture::new();
        let root = launch(&fixture.0).unwrap().root;
        assert!(open_with_an_older_build(&root).is_err());

        // 写到一半就断电的标记仍是自己的标记。
        fs::write(root.join("rxdb-data"), "").unwrap();
        fs::remove_file(root.join("rxdb-files")).unwrap();
        fs::write(root.join("rx-files/keep"), "keep").unwrap();
        drop(launch(&fixture.0).unwrap());
        assert_eq!(fs::read_to_string(root.join("rx-files/keep")).unwrap(), "keep");
        assert!(open_with_an_older_build(&root).is_err());
        assert_eq!(
            fs::read_to_string(root.join("rxdb-data")).unwrap(),
            NEWER_LAYOUT
        );

        // 不是自己写的文件不删，交人工处理。
        fs::write(root.join("rxdb-data"), "someone else's file").unwrap();
        assert!(launch(&fixture.0).is_err());
        assert_eq!(
            fs::read_to_string(root.join("rxdb-data")).unwrap(),
            "someone else's file"
        );
    }

    #[test]
    fn an_erased_workspace_opens_again_beside_the_marker() {
        let fixture = Fixture::new();
        let workspace = launch(&fixture.0).unwrap();
        erase(&workspace.root).unwrap();
        drop(workspace);
        let workspace = launch(&fixture.0).unwrap();
        assert!(workspace.root.join(DATABASES).is_dir());
        assert!(workspace.root.join(FILES).is_dir());
    }

    #[test]
    fn open_refuses_both_generations_of_data_directories() {
        let fixture = Fixture::new();
        let root = Workspace::open(fixture.0.clone()).unwrap().root;
        fs::write(root.join("rx-data/aiao-desktop.sqlite"), b"new").unwrap();
        fs::create_dir_all(root.join("rxdb-data")).unwrap();
        fs::write(root.join("rxdb-data/aiao-desktop.sqlite"), b"old").unwrap();

        assert!(Workspace::open(fixture.0.clone()).is_err());
        assert_eq!(fs::read(root.join("rx-data/aiao-desktop.sqlite")).unwrap(), b"new");
        assert_eq!(fs::read(root.join("rxdb-data/aiao-desktop.sqlite")).unwrap(), b"old");
    }

    #[test]
    fn restart_keeps_native_pointer_and_intent_without_webview_state() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let new_location = r#"{"version":1,"active":"aabbccddeeff","previous":null}"#;
        let restore_intent = r#"{"version":1,"generation":"001122334455"}"#;
        assert!(workspace.registry.read().unwrap().is_empty());
        workspace
            .registry
            .set("aiao-desktop:data-location", Some(new_location))
            .unwrap();
        workspace
            .registry
            .set("aiao-desktop:restore-pending", Some(restore_intent))
            .unwrap();
        assert!(workspace
            .registry
            .set(
                "aiao-desktop:data-location",
                Some(r#"{"version":1,"active":"../wrong","previous":null}"#)
            )
            .is_err());
        assert!(workspace
            .registry
            .set("aiao-desktop:data-location", None)
            .is_err());
        assert!(workspace
            .registry
            .set("another-app:setting", Some(restore_intent))
            .is_err());
        drop(workspace);

        let reopened = Workspace::open(fixture.0.clone()).unwrap();
        let result = reopened.registry.read().unwrap();
        assert_eq!(
            result.get("aiao-desktop:data-location").unwrap(),
            new_location
        );
        assert_eq!(
            result.get("aiao-desktop:restore-pending").unwrap(),
            restore_intent
        );
        reopened
            .registry
            .set("aiao-desktop:restore-pending", None)
            .unwrap();
        assert!(!reopened
            .registry
            .read()
            .unwrap()
            .contains_key("aiao-desktop:restore-pending"));
    }

    #[test]
    fn cannot_invent_a_default_generation_when_native_metadata_is_missing() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let root = workspace.root.clone();
        fs::write(
            root.join(DATABASES)
                .join("aiao-desktop-aabbccddeeff.sqlite"),
            "retained",
        )
        .unwrap();
        drop(workspace);
        fs::remove_file(root.join("workspace-state.sqlite")).unwrap();
        assert!(
            matches!(Workspace::open(fixture.0.clone()), Err(error) if error.kind() == ErrorKind::InvalidData)
        );
        assert!(!root.join("workspace-state.sqlite").exists());
    }

    #[test]
    fn only_one_running_instance_can_open_the_workspace() {
        let fixture = Fixture::new();
        let first = Workspace::open(fixture.0.clone()).unwrap();
        assert!(
            matches!(Workspace::open(fixture.0.clone()), Err(error) if error.kind() == ErrorKind::WouldBlock)
        );
        drop(first);
        assert!(Workspace::open(fixture.0.clone()).is_ok());
    }

    #[test]
    fn native_probe_reads_the_schema_record_without_creating_missing_databases() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let source = workspace.root.join(DATABASES).join("aiao-desktop.sqlite");
        assert_eq!(
            workspace.probe_upgrade(None).unwrap(),
            serde_json::json!({ "hasPreferenceTable": false })
        );
        assert!(!source.exists());
        assert!(workspace.probe_upgrade(Some("../bad")).is_err());
        assert_eq!(
            workspace.probe_upgrade(Some("001122334455")).unwrap(),
            serde_json::json!({ "hasPreferenceTable": false })
        );
        let database = rusqlite::Connection::open(source).unwrap();
        database
            .execute_batch("CREATE TABLE \"desktop$system_preference\" (key TEXT, value TEXT)")
            .unwrap();
        assert_eq!(
            workspace.probe_upgrade(None).unwrap(),
            serde_json::json!({ "hasPreferenceTable": true })
        );
        database
            .execute(
                "INSERT INTO \"desktop$system_preference\" VALUES ('schema:desktop', ?1)",
                [r#"{"version":2026111301,"build":"","upgradedAt":1}"#],
            )
            .unwrap();
        assert_eq!(
            workspace.probe_upgrade(None).unwrap()["recordValue"]["version"],
            2026111301
        );
    }

    #[test]
    fn an_upgrade_snapshot_reads_wal_data_and_copies_bodies_to_a_new_generation() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let databases = workspace.root.join(DATABASES);
        let source = databases.join("aiao-desktop.sqlite");
        let active = rusqlite::Connection::open(&source).unwrap();
        active.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE doc(body TEXT); INSERT INTO doc VALUES ('retained');").unwrap();
        assert!(databases.join("aiao-desktop.sqlite-wal").exists());
        let bodies = workspace.root.join(FILES);
        let source_body = bodies.join("aiao-desktop-files/blobs/original");
        fs::create_dir_all(source_body.parent().unwrap()).unwrap();
        fs::write(&source_body, "local file body").unwrap();

        let target = "001122334455";
        assert!(workspace.stage_upgrade(None, target).is_err());
        workspace
            .registry
            .set(
                "aiao-desktop:restore-pending",
                Some(r#"{"version":1,"generation":"001122334455"}"#),
            )
            .unwrap();
        assert!(workspace
            .stage_upgrade(Some("aabbccddeeff"), target)
            .is_err());
        workspace.stage_upgrade(None, target).unwrap();
        assert_eq!(workspace.registry.read().unwrap().len(), 1);
        let copied =
            rusqlite::Connection::open(databases.join("aiao-desktop-001122334455.sqlite")).unwrap();
        assert_eq!(
            copied
                .query_row("SELECT body FROM doc", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "retained"
        );
        copied
            .execute("UPDATE doc SET body='migrated'", [])
            .unwrap();
        assert_eq!(
            active
                .query_row("SELECT body FROM doc", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "retained"
        );
        let copied_body = bodies.join("aiao-desktop-files-001122334455/blobs/original");
        assert_eq!(fs::read_to_string(&copied_body).unwrap(), "local file body");
        fs::write(copied_body, "changed copy").unwrap();
        assert_eq!(fs::read_to_string(source_body).unwrap(), "local file body");
    }

    #[test]
    fn a_failed_snapshot_can_be_discarded_without_removing_the_active_generation() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let source = workspace
            .root
            .join(DATABASES)
            .join("aiao-desktop-aabbccddeeff.sqlite");
        fs::write(&source, "corrupt database").unwrap();
        let location = r#"{"version":1,"active":"aabbccddeeff","previous":null}"#;
        workspace
            .registry
            .set("aiao-desktop:data-location", Some(location))
            .unwrap();
        workspace
            .registry
            .set(
                "aiao-desktop:restore-pending",
                Some(r#"{"version":1,"generation":"001122334455"}"#),
            )
            .unwrap();
        assert!(workspace
            .stage_upgrade(Some("aabbccddeeff"), "001122334455")
            .is_err());
        workspace
            .registry
            .require_discard_intent("001122334455")
            .unwrap();
        discard_generation(&workspace.root, "001122334455").unwrap();
        assert_eq!(
            workspace.registry.read().unwrap()["aiao-desktop:data-location"],
            location
        );
        assert_eq!(fs::read_to_string(source).unwrap(), "corrupt database");
    }

    #[test]
    fn discarding_an_interrupted_restore_only_removes_its_database_and_files() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let databases = workspace.root.join(DATABASES);
        let candidate = "aiao-desktop-aabbccddeeff.sqlite";
        fs::write(databases.join(candidate), "partial").unwrap();
        fs::write(databases.join(format!("{candidate}-wal")), "partial WAL").unwrap();
        fs::write(databases.join("aiao-desktop.sqlite"), "original").unwrap();
        let target = workspace
            .root
            .join(FILES)
            .join("aiao-desktop-files-aabbccddeeff");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("file.txt"), "incomplete").unwrap();
        for invalid in ["../other", "", "AABBCCDDEEFF", "../abcd12345"] {
            assert!(discard_generation(&workspace.root, invalid).is_err());
        }
        discard_generation(&workspace.root, "aabbccddeeff").unwrap();
        assert!(!target.exists());
        assert!(!databases.join(candidate).exists());
        assert!(!databases.join(format!("{candidate}-wal")).exists());
        assert_eq!(
            fs::read_to_string(databases.join("aiao-desktop.sqlite")).unwrap(),
            "original"
        );
        assert!(discard_generation(&workspace.root, "aabbccddeeff").is_ok());
    }

    #[test]
    fn erase_preserves_exported_backups_and_the_lease() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let backup = fixture.0.join("user.aiao-backup");
        fs::write(&backup, "exported").unwrap();
        fs::write(
            workspace.root.join(DATABASES).join("aiao-desktop.sqlite"),
            "original",
        )
        .unwrap();
        erase(&workspace.root).unwrap();
        assert!(!workspace.root.join(DATABASES).exists());
        assert!(!workspace.root.join(FILES).exists());
        assert_eq!(fs::read_to_string(backup).unwrap(), "exported");
        assert!(
            matches!(Workspace::open(fixture.0.clone()), Err(error) if error.kind() == ErrorKind::WouldBlock)
        );
    }

    #[cfg(unix)]
    #[test]
    fn damaged_storage_must_not_follow_relocated_directories() {
        let fixture = Fixture::new();
        let workspace = Workspace::open(fixture.0.clone()).unwrap();
        let external = fixture.0.join("other");
        fs::create_dir(&external).unwrap();
        fs::write(external.join("important"), "keep").unwrap();
        fs::remove_dir(workspace.root.join(FILES)).unwrap();
        std::os::unix::fs::symlink(&external, workspace.root.join(FILES)).unwrap();
        assert!(discard_generation(&workspace.root, "aabbccddeeff").is_err());
        assert!(erase(&workspace.root).is_err());
        drop(workspace);
        assert!(Workspace::open(fixture.0.clone()).is_err());
        assert_eq!(
            fs::read_to_string(external.join("important")).unwrap(),
            "keep"
        );
    }
}
