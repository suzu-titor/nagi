//! The small picture of a site, as Chromium has it.
use crate::browser::{encode_favicon, MAX_FAVICON_BYTES};
use std::{cell::RefCell, os::raw::c_int, rc::Rc};
use tauri_runtime_cef::cef::*;

type Then = Rc<RefCell<Option<Box<dyn FnOnce(Option<String>)>>>>;

fn read(image: &Image) -> Option<String> {
    let png = image.as_png(1.0, 1, Some(&mut 0), Some(&mut 0))?;
    if png.size() > MAX_FAVICON_BYTES {
        return None;
    }
    let mut bytes = vec![0; png.size()];
    let read = png.data(Some(&mut bytes), 0);
    encode_favicon(bytes.get(..read)?)
}

wrap_download_image_callback! {
    struct Icon {
        then: Then,
    }

    impl DownloadImageCallback {
        fn on_download_image_finished(
            &self,
            _image_url: Option<&CefString>,
            _http_status_code: c_int,
            image: Option<&mut Image>,
        ) {
            if let Some(then) = self.then.take() {
                then(image.and_then(|image| read(image)));
            }
        }
    }
}

/// Fetches the first of a page's icons and hands it over as an address.
pub(crate) fn get(browser: &Browser, urls: &[String], then: impl FnOnce(Option<String>) + 'static) {
    let (Some(url), Some(host)) = (urls.first(), browser.host()) else {
        return then(None);
    };
    let then: Then = Rc::new(RefCell::new(Some(Box::new(then))));
    let url = CefString::from(url.as_str());
    host.download_image(Some(&url), 1, 64, 0, Some(&mut Icon::new(then)));
}
