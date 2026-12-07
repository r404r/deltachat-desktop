//! Bounded wait for the shared runtime `onBeforeQuit` hook.
//!
//! Real quits (main-window close when it actually exits, app menu, tray,
//! and an OS exit request) go through one coordinator. Hide-to-tray and the
//! macOS close-window path never enter it. The UI thread only records the
//! request; the wait itself runs off that thread.

use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use tauri::{State, WebviewWindow};

/// Same bound as Electron `prepareRendererForQuit(2000)`.
pub(crate) const BEFORE_QUIT_TIMEOUT: Duration = Duration::from_millis(2000);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Idle,
    Preparing,
    /// The in-flight wait finished. The next exit request is the real one.
    Armed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ExitRequest {
    /// Prevent this exit and start one bounded wait.
    Start,
    /// A wait is already running. Prevent this exit and do not start another.
    AlreadyPreparing,
    /// Let the process exit.
    Allow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum QuitWait {
    Finished,
    TimedOut,
    FrontendNotReady,
}

struct InnerState {
    phase: Phase,
    finished: bool,
}

struct Inner {
    state: Mutex<InnerState>,
    cv: Condvar,
}

/// Process-wide quit gate. Cheap to clone; clones share one wait.
#[derive(Clone)]
pub(crate) struct QuitCoordinator {
    inner: Arc<Inner>,
}

impl QuitCoordinator {
    pub(crate) fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                state: Mutex::new(InnerState {
                    phase: Phase::Idle,
                    finished: false,
                }),
                cv: Condvar::new(),
            }),
        }
    }

    pub(crate) fn on_exit_requested(&self) -> ExitRequest {
        let mut state = self.inner.state.lock().expect("quit coordinator lock");
        match state.phase {
            Phase::Idle => {
                state.phase = Phase::Preparing;
                state.finished = false;
                ExitRequest::Start
            }
            Phase::Preparing => ExitRequest::AlreadyPreparing,
            Phase::Armed => ExitRequest::Allow,
        }
    }

    /// The main window finished `onBeforeQuit`, including when that hook threw.
    pub(crate) fn frontend_finished(&self) {
        let mut state = self.inner.state.lock().expect("quit coordinator lock");
        state.finished = true;
        self.inner.cv.notify_all();
    }

    /// Blocks the calling thread until the frontend finishes or `timeout` elapses.
    /// Call this off the UI thread.
    pub(crate) fn wait_bounded(&self, timeout: Duration) -> bool {
        let state = self.inner.state.lock().expect("quit coordinator lock");
        let (state, _) = self
            .inner
            .cv
            .wait_timeout_while(state, timeout, |state| !state.finished)
            .expect("quit coordinator lock");
        state.finished
    }

    pub(crate) fn arm_exit(&self) {
        let mut state = self.inner.state.lock().expect("quit coordinator lock");
        state.phase = Phase::Armed;
    }
}

/// Closing the main window quits only when the host is not hiding it.
/// macOS close and an active tray both hide, matching the existing window handler.
///
/// Either result still keeps the window for this `CloseRequested`. wry drops
/// the webview when the event returns without `prevent_close`, and
/// `request_exit` has only queued the real exit.
pub(crate) fn main_window_close_quits(host_is_macos: bool, tray_hides_window: bool) -> bool {
    !host_is_macos && !tray_hides_window
}

/// `before_quit_done` is a main-window command. Child windows keep no quit ack.
pub(crate) fn before_quit_ack_allowed(window_label: &str) -> bool {
    window_label == "main"
}

/// `ExitRequestApi::prevent_exit` ignores [`tauri::RESTART_EXIT_CODE`]
/// (tauri 2.11.2 `app.rs`). Starting a wait on that code cannot stop the restart.
pub(crate) fn exit_code_can_wait(code: Option<i32>) -> bool {
    code != Some(tauri::RESTART_EXIT_CODE)
}

/// Code passed to `AppHandle::exit` after the bounded wait.
/// A user-driven request (`None`) finishes as 0, which is tao `ControlFlow::Exit`.
pub(crate) fn exit_code_to_finish(code: Option<i32>) -> i32 {
    debug_assert!(exit_code_can_wait(code));
    code.unwrap_or(0)
}

/// Main window reports that `onBeforeQuit` settled (success or thrown).
#[tauri::command]
pub fn before_quit_done(
    window: WebviewWindow,
    coord: State<'_, QuitCoordinator>,
) -> Result<(), String> {
    if !before_quit_ack_allowed(window.label()) {
        return Err("before_quit_done can only be called from the main window".to_owned());
    }
    coord.frontend_finished();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn complete_finish_allows_one_exit() {
        let coord = QuitCoordinator::new();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Start);
        coord.frontend_finished();
        assert!(coord.wait_bounded(Duration::from_secs(2)));
        coord.arm_exit();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Allow);
    }

    #[test]
    fn finish_arriving_before_the_wait_still_completes() {
        let coord = QuitCoordinator::new();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Start);
        coord.frontend_finished();
        assert!(coord.wait_bounded(BEFORE_QUIT_TIMEOUT));
    }

    #[test]
    fn timeout_still_arms_exit() {
        let coord = QuitCoordinator::new();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Start);
        assert!(!coord.wait_bounded(Duration::from_millis(30)));
        coord.arm_exit();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Allow);
    }

    #[test]
    fn duplicate_exit_while_preparing_does_not_start_again() {
        let coord = QuitCoordinator::new();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Start);
        assert_eq!(coord.on_exit_requested(), ExitRequest::AlreadyPreparing);
        assert_eq!(coord.on_exit_requested(), ExitRequest::AlreadyPreparing);
        coord.frontend_finished();
        assert!(coord.wait_bounded(Duration::from_millis(50)));
        coord.arm_exit();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Allow);
        assert_eq!(coord.on_exit_requested(), ExitRequest::Allow);
    }

    #[test]
    fn a_rejected_child_ack_does_not_finish_the_wait() {
        let coord = QuitCoordinator::new();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Start);
        if before_quit_ack_allowed("help") {
            coord.frontend_finished();
        }
        assert!(!before_quit_ack_allowed("webxdc"));
        assert!(!coord.wait_bounded(Duration::from_millis(20)));
        coord.arm_exit();
        assert_eq!(coord.on_exit_requested(), ExitRequest::Allow);
    }

    #[test]
    fn only_the_main_window_may_ack() {
        assert!(before_quit_ack_allowed("main"));
        assert!(!before_quit_ack_allowed("help"));
        assert!(!before_quit_ack_allowed(""));
    }

    #[test]
    fn close_hides_on_macos_and_tray_and_quits_otherwise() {
        assert!(!main_window_close_quits(true, false));
        assert!(!main_window_close_quits(true, true));
        assert!(!main_window_close_quits(false, true));
        assert!(main_window_close_quits(false, false));
    }

    #[test]
    fn close_requested_keeps_the_window_before_exit_or_hide() {
        let src = include_str!("lib.rs");
        let start = src
            .find("if let tauri::WindowEvent::CloseRequested { api, .. } = ev {")
            .expect("main close handler");
        let handler = &src[start..start + 1200];
        let decide = handler
            .find("main_window_close_quits")
            .expect("quit or hide decision");
        let keep = handler.find("api.prevent_close()").expect("keep window");
        let exit = handler.find(".exit(0)").expect("queued quit");
        let hide = handler.find(".hide()").expect("hide");
        assert!(decide < keep);
        assert!(keep < exit);
        assert!(keep < hide);
    }

    #[test]
    fn host_wait_is_two_seconds() {
        assert_eq!(BEFORE_QUIT_TIMEOUT, Duration::from_millis(2000));
    }

    #[test]
    fn restart_exit_code_is_not_waited() {
        assert!(!exit_code_can_wait(Some(tauri::RESTART_EXIT_CODE)));
        assert!(exit_code_can_wait(Some(0)));
        assert!(exit_code_can_wait(Some(2)));
        assert!(exit_code_can_wait(None));
    }

    #[test]
    fn finish_keeps_the_requested_code_and_maps_user_exit_to_zero() {
        assert_eq!(exit_code_to_finish(Some(0)), 0);
        assert_eq!(exit_code_to_finish(Some(2)), 2);
        assert_eq!(exit_code_to_finish(None), 0);
        assert_ne!(tauri::RESTART_EXIT_CODE, 0);
    }
}
