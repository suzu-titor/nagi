//! What each of Nagi's interfaces gets on Chromium, before it exists: its right click, its
//! notifications and microphone, and a way back when it loses its process.
use crate::{
    engine::WebviewBuilder,
    menu::{Clicked, Place, RightClick},
};
use std::{os::raw::c_int, sync::Arc};
use tauri::{AppHandle, Url};
use tauri_runtime_cef::{cef::*, PageClient, WebviewBuilderCefExt};

struct Interface {
    app: AppHandle,
    label: String,
}

impl PageClient for Interface {
    fn trusted(&self) -> bool {
        true
    }
    fn crashed(&self) {
        crate::recover::lost(&self.app, &self.label);
    }
    fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
        Some(RightClick::new(Arc::new(Self {
            app: self.app.clone(),
            label: self.label.clone(),
        })))
    }
    fn permission_handler(&self) -> Option<PermissionHandler> {
        Some(Own::new(crate::notices::own_address(self.app.config())))
    }
}

impl Clicked for Interface {
    fn app(&self) -> &AppHandle {
        &self.app
    }
    fn place(&self) -> Option<Place> {
        Some(Place {
            ui: Some(self.label.clone()),
            page: None,
        })
    }
}

/// `cef_permission_request_types_t` and `cef_media_access_permission_types_t`.
const NOTIFICATIONS: u32 = 1 << 15;
const MICROPHONE: u32 = 1;

fn from_here(own: &Url, origin: Option<&CefString>) -> bool {
    let from = origin.and_then(|origin| Url::parse(&origin.to_string()).ok());
    from.is_some_and(|from| from.origin() == own.origin())
}

wrap_permission_handler! {
    // The interface may show notifications and hear dictation, and nothing else that would
    // need asking.
    struct Own {
        own: Url,
    }

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            origin: Option<&CefString>,
            wants: u32,
            callback: Option<&mut MediaAccessCallback>,
        ) -> c_int {
            if let Some(callback) = callback {
                let hears = wants == MICROPHONE && from_here(&self.own, origin);
                callback.cont(if hears { wants } else { 0 });
            }
            1
        }

        fn on_show_permission_prompt(
            &self,
            _browser: Option<&mut Browser>,
            _prompt: u64,
            origin: Option<&CefString>,
            wants: u32,
            callback: Option<&mut PermissionPromptCallback>,
        ) -> c_int {
            if let Some(callback) = callback {
                let shows = wants == NOTIFICATIONS && from_here(&self.own, origin);
                callback.cont(if shows {
                    PermissionRequestResult::ACCEPT
                } else {
                    PermissionRequestResult::DISMISS
                });
            }
            1
        }
    }
}

pub(crate) fn prepare(builder: WebviewBuilder, app: &AppHandle, label: &str) -> WebviewBuilder {
    builder
        .initialization_script("window.__NAGI_CHROMIUM__ = true")
        .page_client(Arc::new(Interface {
            app: app.clone(),
            label: label.to_owned(),
        }))
}
