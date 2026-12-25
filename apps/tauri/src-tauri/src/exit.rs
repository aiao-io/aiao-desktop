use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, UserAttentionType};

use crate::MAIN_WINDOW;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ExitIntent {
    Quit,
    EraseWorkspace,
    RetainWorkspace,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct ExitRequest {
    id: u32,
    intent: ExitIntent,
}

#[derive(Default)]
pub(crate) struct ExitGate(Mutex<ExitState>);

#[derive(Default)]
struct ExitState {
    armed: bool,
    sequence: u32,
    pending: Option<ExitRequest>,
    approved: bool,
    /// AppKit 正等着答复能不能退出；值是页面有没有确认收到这次的请求。
    terminating: Option<bool>,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Terminate {
    Now,
    AfterReply(ExitRequest),
    AlreadyAsking,
}

impl ExitState {
    fn request(&mut self, intent: ExitIntent) -> Option<ExitRequest> {
        if !self.armed || self.approved {
            return None;
        }
        if let Some(pending) = self.pending {
            return (intent == ExitIntent::Quit || pending.intent == intent).then_some(pending);
        }
        self.sequence += 1;
        let request = ExitRequest {
            id: self.sequence,
            intent,
        };
        self.pending = Some(request);
        Some(request)
    }

    #[cfg(any(target_os = "macos", test))]
    fn terminate(&mut self) -> Terminate {
        if self.terminating.is_some() {
            return Terminate::AlreadyAsking;
        }
        let Some(request) = self.request(ExitIntent::Quit) else {
            return Terminate::Now;
        };
        self.terminating = Some(false);
        Terminate::AfterReply(request)
    }

    fn check(&self, request: u32) -> Result<(), &'static str> {
        (self.pending.map(|pending| pending.id) == Some(request))
            .then_some(())
            .ok_or("The native exit request is no longer pending")
    }

    /// 页面确认收到请求，AppKit 从此不限时地等答复；没有在等时没有东西要改。
    fn receive(&mut self, request: u32) {
        if self.check(request).is_ok() {
            self.terminating = self.terminating.map(|_| true);
        }
    }

    /// 时限到了页面还没确认收到，就不再让 AppKit 等；请求留着，页面恢复后照常询问。
    /// 返回要不要答复 AppKit。
    #[cfg(any(target_os = "macos", test))]
    fn expire(&mut self, request: u32) -> bool {
        let expired = self.check(request).is_ok() && self.terminating == Some(false);
        if expired {
            self.terminating = None;
        }
        expired
    }

    /// 返回 AppKit 是不是在等这次的答复。
    fn resolve(&mut self, request: u32, approved: bool) -> Result<bool, &'static str> {
        self.check(request)?;
        self.pending = None;
        self.approved = approved;
        Ok(self.terminating.take().is_some())
    }
}

impl ExitGate {
    pub(crate) fn arm(&self) -> Option<ExitRequest> {
        let mut state = self.0.lock().unwrap();
        state.armed = true;
        state.pending
    }
}

#[tauri::command]
pub(crate) fn desktop_request_exit(
    intent: ExitIntent,
    app: AppHandle,
    gate: State<'_, ExitGate>,
) -> Result<(), String> {
    if intent == ExitIntent::Quit {
        app.exit(0);
        return Ok(());
    }
    let request = gate.0.lock().unwrap().request(intent).ok_or_else(|| {
        "The desktop is not ready or another exit request is already open".to_owned()
    })?;
    emit_request(&app, request).map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn desktop_exit_pending(gate: State<'_, ExitGate>) -> Option<ExitRequest> {
    gate.arm()
}

/// 页面一收到请求就确认，与答复分开：据此分辨用户还在考虑，还是页面没有反应。
#[tauri::command]
pub(crate) fn desktop_exit_received(request: u32, gate: State<'_, ExitGate>) {
    gate.0.lock().unwrap().receive(request);
}

/// 页面要询问用户时才调用；能立即答复的退出不会把窗口弹出来。
#[tauri::command]
pub(crate) fn desktop_exit_asking(
    request: u32,
    app: AppHandle,
    gate: State<'_, ExitGate>,
) -> Result<(), String> {
    gate.0.lock().unwrap().check(request)?;
    bring_to_front(&app).map_err(|error| error.to_string())
}

/// 窗口可能被隐藏、最小化或压在别的应用后面，询问开在里面就没有人看得见。
fn bring_to_front(app: &AppHandle) -> tauri::Result<()> {
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or(tauri::Error::WindowNotFound)?;
    #[cfg(target_os = "macos")]
    app.show()?;
    window.unminimize()?;
    // macOS 上刚还原的窗口要先排到前面才不算最小化，否则 set_focus 什么也不做。
    window.show()?;
    window.set_focus()?;
    // 系统可能不让应用自己跳到前台：图标提醒到用户切过来为止，已在前台时不起作用。
    window.request_user_attention(Some(UserAttentionType::Critical))
}

#[tauri::command]
pub(crate) fn desktop_resolve_exit(
    request: u32,
    approved: bool,
    app: AppHandle,
    gate: State<'_, ExitGate>,
) -> Result<(), &'static str> {
    let terminating = gate.0.lock().unwrap().resolve(request, approved)?;
    if terminating {
        reply_to_terminate(&app, approved);
    } else if approved {
        app.exit(0);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn reply_to_terminate(app: &AppHandle, approved: bool) {
    let replied = app.run_on_main_thread(move || {
        let main = objc2::MainThreadMarker::new().expect("Tauri runs this on the main thread");
        objc2_app_kit::NSApplication::sharedApplication(main)
            .replyToApplicationShouldTerminate(approved);
    });
    if let Err(error) = replied {
        eprintln!("Cannot answer the macOS quit request: {error}");
    }
}

/// 页面确认收到请求的时限；过了多半是页面没有反应，不能让注销一直等。
#[cfg(target_os = "macos")]
const RECEIPT_LIMIT: std::time::Duration = std::time::Duration::from_secs(10);

#[cfg(target_os = "macos")]
fn limit_receipt(app: &AppHandle, request: u32) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(RECEIPT_LIMIT);
        let guarded = app.clone();
        // 判断和答复都放在主线程上，中间插不进页面的答复，也插不进下一次退出。
        let queued = app.run_on_main_thread(move || {
            let gate = guarded.state::<ExitGate>();
            let expired = gate.0.lock().unwrap().expire(request);
            if expired {
                reply_to_terminate(&guarded, false);
            }
        });
        if let Err(error) = queued {
            eprintln!("Cannot stop waiting for the macOS quit request: {error}");
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn reply_to_terminate(_: &AppHandle, _: bool) {
    unreachable!("Only AppKit waits for an answer before quitting");
}

pub(crate) fn protect(app: &AppHandle, prevent: impl FnOnce()) {
    let Some(gate) = app.try_state::<ExitGate>() else {
        return;
    };
    let Some(request) = gate.0.lock().unwrap().request(ExitIntent::Quit) else {
        return;
    };
    prevent();
    if let Err(error) = emit_request(app, request) {
        eprintln!("Cannot deliver native exit request: {error}");
    }
}

fn emit_request(app: &AppHandle, request: ExitRequest) -> tauri::Result<()> {
    app.emit_to(
        EventTarget::webview_window(MAIN_WINDOW),
        "desktop-exit-requested",
        request,
    )
}

#[cfg(target_os = "macos")]
static GUARDED_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

/// 从 Dock 图标菜单退出、注销和关机走 AppKit 的 terminate，不发 Tauri 的 ExitRequested；接进同一套询问。
#[cfg(target_os = "macos")]
pub(crate) fn guard_terminate(app: &AppHandle) -> Result<(), &'static str> {
    use objc2::runtime::{AnyObject, Imp, Sel};
    use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};

    type ShouldTerminate =
        extern "C-unwind" fn(&AnyObject, Sel, *const AnyObject) -> NSApplicationTerminateReply;

    extern "C-unwind" fn should_terminate(
        _: &AnyObject,
        _: Sel,
        _: *const AnyObject,
    ) -> NSApplicationTerminateReply {
        let Some(app) = GUARDED_APP.get() else {
            return NSApplicationTerminateReply::TerminateNow;
        };
        let decision = app.state::<ExitGate>().0.lock().unwrap().terminate();
        match decision {
            Terminate::Now => NSApplicationTerminateReply::TerminateNow,
            Terminate::AlreadyAsking => NSApplicationTerminateReply::TerminateCancel,
            Terminate::AfterReply(request) => {
                if let Err(error) = emit_request(app, request) {
                    eprintln!("Cannot deliver native exit request: {error}");
                }
                limit_receipt(app, request.id);
                /* 不直接取消：没有未保存的内容时，取消会让每次注销都被打断。 */
                NSApplicationTerminateReply::TerminateLater
            }
        }
    }

    let main = objc2::MainThreadMarker::new().ok_or("The quit guard needs the main thread")?;
    let delegate = NSApplication::sharedApplication(main)
        .delegate()
        .ok_or("The macOS application delegate is missing")?;
    let delegate: &AnyObject = (*delegate).as_ref();
    GUARDED_APP
        .set(app.clone())
        .map_err(|_| "The quit guard is already installed")?;
    // SAFETY: 签名和类型编码与 AppKit 声明的
    // `- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender` 一致。
    let added = unsafe {
        objc2::ffi::class_addMethod(
            std::ptr::from_ref(delegate.class()).cast_mut(),
            objc2::sel!(applicationShouldTerminate:),
            std::mem::transmute::<ShouldTerminate, Imp>(should_terminate),
            c"Q@:@".as_ptr(),
        )
    };
    added
        .as_bool()
        .then_some(())
        .ok_or("The macOS application delegate already decides when to quit")
}

#[cfg(target_os = "macos")]
pub(crate) const QUIT_ITEM: &str = "desktop-quit";

#[cfg(target_os = "macos")]
pub(crate) fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    let menu = Menu::default(app)?;
    let items = menu.items()?;
    let app_menu = items
        .first()
        .and_then(MenuItemKind::as_submenu)
        .expect("Tauri's macOS menu starts with the application menu");
    let quit = app_menu
        .items()?
        .pop()
        .expect("Tauri's application menu ends with Quit");
    let title = quit.as_predefined_menuitem_unchecked().text()?;
    // AppKit 的内建 Quit 直接 terminate，不会先发出 Tauri ExitRequested。
    app_menu.remove(&quit)?;
    app_menu.append(&MenuItem::with_id(
        app,
        QUIT_ITEM,
        title,
        true,
        Some("CmdOrCtrl+Q"),
    )?)?;
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_early_exit_before_the_app_can_edit_and_replays_pending_after_listen() {
        let gate = ExitGate::default();
        assert_eq!(gate.0.lock().unwrap().request(ExitIntent::Quit), None);
        assert_eq!(
            gate.0.lock().unwrap().request(ExitIntent::EraseWorkspace),
            None
        );
        assert_eq!(gate.arm(), None);
        let request = ExitRequest {
            id: 1,
            intent: ExitIntent::Quit,
        };
        assert_eq!(
            gate.0.lock().unwrap().request(ExitIntent::Quit),
            Some(request)
        );
        assert_eq!(gate.arm(), Some(request));
        assert_eq!(
            gate.0.lock().unwrap().request(ExitIntent::Quit),
            Some(request)
        );
    }

    #[test]
    fn only_a_current_approval_releases_the_native_exit() {
        let mut state = ExitState {
            armed: true,
            ..ExitState::default()
        };
        let first = state.request(ExitIntent::Quit).unwrap();
        assert!(state.resolve(first.id, false).is_ok());
        assert!(state.resolve(first.id, true).is_err());
        let second = state.request(ExitIntent::Quit).unwrap();
        assert_ne!(first.id, second.id);
        assert!(state.resolve(first.id, true).is_err());
        assert_eq!(state.request(ExitIntent::Quit), Some(second));
        assert!(state.resolve(second.id, true).is_ok());
        assert_eq!(state.request(ExitIntent::Quit), None);
    }

    #[test]
    fn appkit_waits_for_the_same_answer_and_is_asked_only_once() {
        let mut state = ExitState::default();
        assert_eq!(state.terminate(), Terminate::Now);
        state.armed = true;
        let Terminate::AfterReply(request) = state.terminate() else {
            panic!("AppKit must wait once the desktop can hold unsaved work");
        };
        assert_eq!(state.request(ExitIntent::Quit), Some(request));
        assert_eq!(state.terminate(), Terminate::AlreadyAsking);
        assert_eq!(state.resolve(request.id, false), Ok(true));

        let menu = state.request(ExitIntent::Quit).unwrap();
        assert_eq!(state.resolve(menu.id, false), Ok(false));

        let menu = state.request(ExitIntent::Quit).unwrap();
        assert_eq!(state.terminate(), Terminate::AfterReply(menu));
        assert_eq!(state.resolve(menu.id, true), Ok(true));
        assert_eq!(state.terminate(), Terminate::Now);
    }

    /// AppKit 开始等答复，返回它在等的请求。
    fn waiting() -> (ExitState, ExitRequest) {
        let mut state = ExitState {
            armed: true,
            ..ExitState::default()
        };
        let Terminate::AfterReply(request) = state.terminate() else {
            panic!("AppKit must wait once the desktop can hold unsaved work");
        };
        (state, request)
    }

    #[test]
    fn a_page_that_confirmed_receipt_has_no_time_limit() {
        let (mut state, request) = waiting();
        state.receive(request.id);
        assert!(!state.expire(request.id));
        assert_eq!(state.terminate(), Terminate::AlreadyAsking);
        assert!(!state.expire(request.id));
        assert_eq!(state.resolve(request.id, true), Ok(true));
    }

    #[test]
    fn a_silent_page_stops_holding_up_the_logout_but_keeps_the_request() {
        let (mut state, request) = waiting();
        assert_eq!(state.terminate(), Terminate::AlreadyAsking);
        assert!(state.expire(request.id));
        assert!(!state.expire(request.id), "AppKit is answered only once");
        assert_eq!(state.pending, Some(request));
        assert!(!state.approved);

        // 页面仍然没有反应：再次退出重新限时，前一次的确认不算数。
        assert_eq!(state.terminate(), Terminate::AfterReply(request));
        assert!(state.expire(request.id));
        state.receive(request.id);
        assert_eq!(state.terminate(), Terminate::AfterReply(request));
        assert!(state.expire(request.id));
    }

    #[test]
    fn a_page_that_recovers_after_the_limit_still_decides() {
        for approved in [true, false] {
            let (mut state, request) = waiting();
            assert!(state.expire(request.id));
            state.receive(request.id);
            assert_eq!(state.request(ExitIntent::Quit), Some(request));
            // AppKit 已经得到答复：批准后由 desktop_resolve_exit 走普通退出。
            assert_eq!(state.resolve(request.id, approved), Ok(false));
            assert_eq!(state.request(ExitIntent::Quit).is_none(), approved);
        }
    }

    #[test]
    fn an_old_time_limit_or_receipt_does_not_touch_the_next_request() {
        let (mut state, first) = waiting();
        assert_eq!(state.resolve(first.id, false), Ok(true));
        assert!(!state.expire(first.id));
        let Terminate::AfterReply(second) = state.terminate() else {
            panic!("The next quit must ask again");
        };
        assert!(!state.expire(first.id));
        state.receive(first.id);
        assert!(state.expire(second.id));
    }

    #[test]
    fn a_reloaded_page_picks_the_request_up_before_and_after_the_limit() {
        let gate = ExitGate::default();
        gate.arm();
        let Terminate::AfterReply(request) = gate.0.lock().unwrap().terminate() else {
            panic!("AppKit must wait once the desktop can hold unsaved work");
        };
        // 读回请求还不算收到：页面可能在这之后停住。
        assert_eq!(gate.arm(), Some(request));
        assert!(gate.0.lock().unwrap().expire(request.id));
        assert_eq!(gate.arm(), Some(request));

        let again = gate.0.lock().unwrap().terminate();
        assert_eq!(again, Terminate::AfterReply(request));
        assert_eq!(gate.arm(), Some(request));
        gate.0.lock().unwrap().receive(request.id);
        assert!(!gate.0.lock().unwrap().expire(request.id));
        assert_eq!(gate.0.lock().unwrap().resolve(request.id, true), Ok(true));
    }

    #[test]
    fn an_erase_choice_cannot_replace_an_ordinary_exit_request() {
        let mut state = ExitState {
            armed: true,
            ..ExitState::default()
        };
        let keep = state.request(ExitIntent::Quit).unwrap();
        assert_eq!(state.request(ExitIntent::EraseWorkspace), None);
        assert_eq!(state.pending, Some(keep));
        assert!(state.resolve(keep.id, false).is_ok());

        let erase = state.request(ExitIntent::EraseWorkspace).unwrap();
        assert_eq!(erase.intent, ExitIntent::EraseWorkspace);
        assert_eq!(state.request(ExitIntent::Quit), Some(erase));
        assert_eq!(
            serde_json::to_value(erase).unwrap(),
            serde_json::json!({ "id": erase.id, "intent": "erase-workspace" })
        );
        assert!(state.resolve(erase.id, false).is_ok());
        assert_eq!(
            state.request(ExitIntent::Quit).unwrap().intent,
            ExitIntent::Quit
        );
        let keep = state.request(ExitIntent::Quit).unwrap();
        assert!(state.resolve(keep.id, false).is_ok());
        let retained = state.request(ExitIntent::RetainWorkspace).unwrap();
        assert_eq!(state.request(ExitIntent::EraseWorkspace), None);
        assert_eq!(state.request(ExitIntent::Quit), Some(retained));
    }
}
