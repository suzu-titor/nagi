//! For a page that nobody sees: it downloads nothing, asks nothing and says nothing.
use std::os::raw::c_int;
use tauri_runtime_cef::cef::*;

wrap_download_handler! {
    pub(crate) struct Downloads;

    impl DownloadHandler {
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _method: Option<&CefString>,
        ) -> c_int {
            0
        }
    }
}

wrap_jsdialog_handler! {
    pub(crate) struct Dialogs;

    impl JsdialogHandler {
        fn on_jsdialog(
            &self,
            _browser: Option<&mut Browser>,
            _origin: Option<&CefString>,
            _kind: JsdialogType,
            _message: Option<&CefString>,
            _default: Option<&CefString>,
            _callback: Option<&mut JsdialogCallback>,
            suppress: Option<&mut c_int>,
        ) -> c_int {
            if let Some(suppress) = suppress {
                *suppress = 1;
            }
            0
        }
        fn on_before_unload_dialog(
            &self,
            _browser: Option<&mut Browser>,
            _message: Option<&CefString>,
            _reload: c_int,
            callback: Option<&mut JsdialogCallback>,
        ) -> c_int {
            if let Some(callback) = callback {
                callback.cont(1, None);
            }
            1
        }
    }
}

wrap_permission_handler! {
    pub(crate) struct Permissions;

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _origin: Option<&CefString>,
            _wanted: u32,
            callback: Option<&mut MediaAccessCallback>,
        ) -> c_int {
            if let Some(callback) = callback {
                callback.cancel();
            }
            1
        }
        fn on_show_permission_prompt(
            &self,
            _browser: Option<&mut Browser>,
            _prompt: u64,
            _origin: Option<&CefString>,
            _wanted: u32,
            callback: Option<&mut PermissionPromptCallback>,
        ) -> c_int {
            if let Some(callback) = callback {
                callback.cont(PermissionRequestResult::DENY);
            }
            1
        }
    }
}
