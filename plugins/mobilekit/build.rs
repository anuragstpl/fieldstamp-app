// Every command is implemented natively (Kotlin on Android, Swift on iOS). Tauri routes a
// plugin command that Rust does not handle straight to the native plugin, so listing the
// names here is enough: it generates the `allow-*` permissions for them.
const COMMANDS: &[&str] = &[
    "show_banner",
    "hide_banner",
    "get_layout",
    "set_system_bars",
    "keep_awake",
    "request_review",
    "device_info",
    "check_permissions",
    "request_permissions",
    "location_start",
    "location_stop",
    "geocode",
    "save_to_gallery",
    "share_files",
    "open_maps",
    "open_settings",
    "register_listener",
    "remove_listener",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
