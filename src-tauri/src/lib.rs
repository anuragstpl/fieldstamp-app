//! FieldStamp: the app's commands. The screens (src/) capture and stamp the photo;
//! this side writes the EXIF tags, keeps the files and the project list, and builds reports.

use fieldstamp_core::exif::{add_exif, jpeg_size, ExifMeta};
use fieldstamp_core::geo::CoordFormat;
use fieldstamp_core::store::{folder_name, Photo, Project, ProjectSummary, Store};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request};
use tauri::{Manager, State};

struct App {
    store: Mutex<Store>,
    data: PathBuf,
    cache: PathBuf,
}

impl App {
    fn store_path(&self) -> PathBuf {
        self.data.join("projects.json")
    }

    fn save(&self, s: &Store) -> Result<(), String> {
        s.save(&self.store_path()).map_err(|e| format!("Could not save the project list: {e}"))
    }

    fn snapshot(&self, s: &Store) -> Snapshot {
        Snapshot {
            current: s.current.clone(),
            projects: s.summaries(),
            data_dir: self.data.to_string_lossy().into_owned(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    current: Option<String>,
    projects: Vec<ProjectSummary>,
    /// Absolute folder the photo `file` and `thumb` paths are relative to.
    data_dir: String,
}

type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Ids come from the screens; keep them to safe file-name characters.
fn safe_id(id: &str) -> Res<&str> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(id)
    } else {
        Err("bad id".into())
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The request body as bytes. Desktop and iOS send it raw; Android's WebView cannot hand a
/// request body to the app, so there the page sends `{ "base64": "..." }` as JSON instead.
fn body_bytes<'a>(request: &'a Request<'_>) -> Option<std::borrow::Cow<'a, [u8]>> {
    use base64::Engine;
    use std::borrow::Cow;
    match request.body() {
        InvokeBody::Raw(b) => Some(Cow::Borrowed(b.as_slice())),
        InvokeBody::Json(v) => match v.get("base64").and_then(|s| s.as_str()) {
            Some(s) => base64::engine::general_purpose::STANDARD.decode(s).ok().map(Cow::Owned),
            None => v
                .as_array()?
                .iter()
                .map(|n| n.as_u64().and_then(|n| u8::try_from(n).ok()))
                .collect::<Option<Vec<u8>>>()
                .map(Cow::Owned),
        },
    }
}


#[tauri::command]
fn init(state: State<App>, new_id: String, default_name: String, now: i64) -> Res<Snapshot> {
    let mut s = state.store.lock().unwrap();
    let before = s.clone();
    s.ensure_current(safe_id(&new_id)?, &default_name, now);
    if *s != before {
        state.save(&s)?;
    }
    // Shared files from earlier sessions are no longer needed.
    let _ = std::fs::remove_dir_all(state.cache.join("share"));
    Ok(state.snapshot(&s))
}

#[tauri::command]
fn snapshot(state: State<App>) -> Snapshot {
    let s = state.store.lock().unwrap();
    state.snapshot(&s)
}

#[tauri::command]
fn project_get(state: State<App>, id: String) -> Res<Project> {
    let s = state.store.lock().unwrap();
    s.project(&id).cloned().map_err(err)
}

#[tauri::command]
fn project_create(state: State<App>, id: String, name: String, now: i64) -> Res<Snapshot> {
    let mut s = state.store.lock().unwrap();
    s.create(safe_id(&id)?, &name, now).map_err(err)?;
    state.save(&s)?;
    Ok(state.snapshot(&s))
}

#[tauri::command]
fn project_rename(state: State<App>, id: String, name: String) -> Res<Snapshot> {
    let mut s = state.store.lock().unwrap();
    s.rename(&id, &name).map_err(err)?;
    state.save(&s)?;
    Ok(state.snapshot(&s))
}

#[tauri::command]
fn project_select(state: State<App>, id: String) -> Res<Snapshot> {
    let mut s = state.store.lock().unwrap();
    s.set_current(&id).map_err(err)?;
    state.save(&s)?;
    Ok(state.snapshot(&s))
}

#[tauri::command]
fn project_delete(state: State<App>, id: String) -> Res<Snapshot> {
    let mut s = state.store.lock().unwrap();
    let photos = s.delete(&id).map_err(err)?;
    state.save(&s)?;
    for p in photos {
        let _ = std::fs::remove_file(state.data.join(&p.file));
        let _ = std::fs::remove_file(state.data.join(&p.thumb));
    }
    let _ = std::fs::remove_dir_all(state.data.join("photos").join(safe_id(&id)?));
    let _ = std::fs::remove_dir_all(state.data.join("thumbs").join(safe_id(&id)?));
    Ok(state.snapshot(&s))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ShotMeta {
    taken_ms: i64,
    tz_offset_min: i32,
    lat: Option<f64>,
    lon: Option<f64>,
    alt: Option<f64>,
    heading: Option<f64>,
    accuracy: Option<f64>,
    description: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Written {
    /// Absolute path (for the gallery and sharing).
    path: String,
    /// Path relative to the data folder (for the project list).
    rel: String,
    width: u32,
    height: u32,
}

/// Writes one JPEG of a shot. Body: the JPEG bytes. Headers: `x-kind` (full, raw, medium,
/// thumb), `x-project`, `x-id`, and `x-meta` (URL-encoded JSON for the EXIF tags).
#[tauri::command]
fn photo_file(state: State<App>, request: Request<'_>) -> Res<Written> {
    let Some(bytes) = body_bytes(&request) else {
        return Err("expected the image bytes".into());
    };
    let bytes: &[u8] = &bytes;
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let kind = header("x-kind");
    let project = header("x-project");
    let id = header("x-id");
    let (project, id) = (safe_id(&project)?, safe_id(&id)?);
    let meta: ShotMeta = serde_json::from_str(&percent_decode(&header("x-meta"))).unwrap_or_default();

    let (base, rel) = match kind.as_str() {
        "full" => (&state.cache, format!("shots/{id}.jpg")),
        "raw" => (&state.cache, format!("shots/{id}-unstamped.jpg")),
        "medium" => (&state.data, format!("photos/{project}/{id}.jpg")),
        "thumb" => (&state.data, format!("thumbs/{project}/{id}.jpg")),
        _ => return Err("unknown kind".into()),
    };
    let out = if kind == "thumb" {
        bytes.to_vec()
    } else {
        let exif = ExifMeta {
            taken_ms: meta.taken_ms,
            tz_offset_min: meta.tz_offset_min,
            lat: meta.lat,
            lon: meta.lon,
            alt: meta.alt,
            heading: meta.heading,
            accuracy: meta.accuracy,
            description: meta.description,
        };
        add_exif(bytes, &exif).map_err(err)?
    };
    let path = base.join(&rel);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    std::fs::write(&path, &out).map_err(|e| format!("Could not save the photo: {e}"))?;
    let (width, height) = jpeg_size(&out).unwrap_or((0, 0));
    Ok(Written { path: path.to_string_lossy().into_owned(), rel, width, height })
}

#[tauri::command]
fn photo_commit(state: State<App>, project: String, photo: Photo) -> Res<Snapshot> {
    let mut s = state.store.lock().unwrap();
    safe_id(&photo.id)?;
    let id = photo.id.clone();
    s.add_photo(&project, photo).map_err(err)?;
    state.save(&s)?;
    for name in [format!("shots/{id}.jpg"), format!("shots/{id}-unstamped.jpg")] {
        let _ = std::fs::remove_file(state.cache.join(name));
    }
    Ok(state.snapshot(&s))
}

/// Removes a shot's temporary files if saving it failed half way.
#[tauri::command]
fn photo_discard(state: State<App>, project: String, id: String) -> Res<()> {
    let (project, id) = (safe_id(&project)?, safe_id(&id)?);
    for p in [
        state.cache.join(format!("shots/{id}.jpg")),
        state.cache.join(format!("shots/{id}-unstamped.jpg")),
        state.data.join(format!("photos/{project}/{id}.jpg")),
        state.data.join(format!("thumbs/{project}/{id}.jpg")),
    ] {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

#[tauri::command]
fn photo_note(state: State<App>, project: String, photo: String, note: String) -> Res<Project> {
    let mut s = state.store.lock().unwrap();
    s.update_note(&project, &photo, &note).map_err(err)?;
    state.save(&s)?;
    s.project(&project).cloned().map_err(err)
}

/// Takes a photo out of the project (and deletes the app's copies). The gallery copy stays.
#[tauri::command]
fn photo_delete(state: State<App>, project: String, photo: String) -> Res<Snapshot> {
    let mut s = state.store.lock().unwrap();
    let p = s.delete_photo(&project, &photo).map_err(err)?;
    state.save(&s)?;
    let _ = std::fs::remove_file(state.data.join(&p.file));
    let _ = std::fs::remove_file(state.data.join(&p.thumb));
    Ok(state.snapshot(&s))
}

fn share_dir(state: &App) -> Res<PathBuf> {
    let dir = state.cache.join("share");
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

/// Builds the project's PDF report in the share folder and returns its path.
#[tauri::command]
fn report_pdf(state: State<App>, project: String, dms: bool, now: i64, tz_offset_min: i32) -> Res<String> {
    let p = {
        let s = state.store.lock().unwrap();
        s.project(&project).cloned().map_err(err)?
    };
    let fmt = if dms { CoordFormat::Dms } else { CoordFormat::Decimal };
    let data = state.data.clone();
    let pdf = fieldstamp_core::project_report(&p, |ph| std::fs::read(data.join(&ph.file)).ok(), now, tz_offset_min, fmt);
    let path = share_dir(&state)?.join(format!("{} report.pdf", folder_name(&p.name)));
    std::fs::write(&path, pdf).map_err(|e| format!("Could not write the report: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Copies the app's medium copies of these photos (all if `ids` is empty) to the share folder.
#[tauri::command]
fn share_copies(state: State<App>, project: String, ids: Vec<String>) -> Res<Vec<String>> {
    let p = {
        let s = state.store.lock().unwrap();
        s.project(&project).cloned().map_err(err)?
    };
    let dir = share_dir(&state)?;
    let mut out = Vec::new();
    for (i, ph) in p.photos.iter().enumerate() {
        if !ids.is_empty() && !ids.contains(&ph.id) {
            continue;
        }
        let dest = dir.join(format!("{} {:03}.jpg", folder_name(&p.name), i + 1));
        if std::fs::copy(state.data.join(&ph.file), &dest).is_ok() {
            out.push(dest.to_string_lossy().into_owned());
        }
    }
    if out.is_empty() {
        return Err("No photos to share yet.".into());
    }
    Ok(out)
}

fn app_dirs(app: &tauri::App) -> (PathBuf, PathBuf) {
    let data = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("fieldstamp"));
    let cache = app.path().app_cache_dir().unwrap_or_else(|_| data.join("cache"));
    (data, cache)
}

fn load_store(path: &Path) -> Store {
    Store::load(path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_mobilekit::init())
        .setup(|app| {
            let (data, cache) = app_dirs(app);
            let _ = std::fs::create_dir_all(&data);
            let _ = std::fs::create_dir_all(&cache);
            let store = load_store(&data.join("projects.json"));
            app.manage(App { store: Mutex::new(store), data, cache });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            init,
            snapshot,
            project_get,
            project_create,
            project_rename,
            project_select,
            project_delete,
            photo_file,
            photo_commit,
            photo_discard,
            photo_note,
            photo_delete,
            report_pdf,
            share_copies,
        ])
        .run(tauri::generate_context!())
        .expect("error while running FieldStamp");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_headers() {
        assert_eq!(percent_decode("%7B%22a%22%3A%22Sector%2062%C2%B0%22%7D"), "{\"a\":\"Sector 62°\"}");
        assert!(safe_id("m2x9-ab_1").is_ok());
        assert!(safe_id("../etc").is_err());
        assert!(safe_id("").is_err());
    }
}
