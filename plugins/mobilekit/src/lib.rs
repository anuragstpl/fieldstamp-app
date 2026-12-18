//! Native helpers shared by the apps' screens.
//!
//! Commands (call from JS with `invoke('plugin:mobilekit|<name>', args)`):
//! - `show_banner { adUnitId, background }` / `hide_banner`: AdMob anchored adaptive banner pinned to the bottom
//! - `get_layout` -> `{ top, bottom, banner }` in CSS px; the same object is also sent as the `layout` event
//! - `set_system_bars { dark }`: light or dark status/navigation bar icons
//! - `keep_awake { on }`: keep the screen on while a screen needs it
//! - `device_info` -> `{ sdk, model }`
//! - `check_permissions` / `request_permissions { permissions: ["location", "camera", "storage"] }`
//! - `location_start` / `location_stop`: `location` events `{ lat, lon, accuracy, alt?, time, provider }`,
//!   `heading` events `{ deg, trueNorth }`, `providers` events `{ gps, network }`
//! - `geocode { lat, lon }` -> `{ line, short, country, locality }` (phone's own geocoder)
//! - `save_to_gallery { path, album, name, takenMs }` -> `{ uri }`: JPEG into DCIM/<album>
//! - `share_files { paths, uris, mime, title }`: system share sheet
//! - `open_maps { lat, lon, label }`, `open_settings { which: "app" | "location" }`
//!
//! On desktop the commands are not available; the frontend only calls them on mobile.

use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

mod error;
pub use error::{Error, Result};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_mobilekit);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("mobilekit")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _api.register_android_plugin("com.anuragstpl.mobilekit", "MobileKitPlugin")?;
            #[cfg(target_os = "ios")]
            _api.register_ios_plugin(init_plugin_mobilekit)?;
            Ok(())
        })
        .build()
}
