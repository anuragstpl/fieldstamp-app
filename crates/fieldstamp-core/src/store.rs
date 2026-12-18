//! Projects and the photos taken in them, saved as one small JSON file.
//!
//! The full-size stamped photo lives in the phone's gallery (DCIM/FieldStamp/<project>);
//! the app keeps a medium copy (for the PDF report and the viewer) and a thumbnail.

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Photo {
    pub id: String,
    pub taken_ms: i64,
    #[serde(default)]
    pub tz_offset_min: i32,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub accuracy: Option<f64>,
    pub alt: Option<f64>,
    pub heading: Option<f64>,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub note: String,
    /// Medium copy, relative to the app's data folder.
    pub file: String,
    /// Thumbnail, relative to the app's data folder.
    pub thumb: String,
    /// The full-size photo in the gallery (content:// URI on Android, asset id on iOS).
    #[serde(default)]
    pub gallery: Option<String>,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub created_ms: i64,
    #[serde(default)]
    pub photos: Vec<Photo>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub folder: String,
    pub count: usize,
    pub created_ms: i64,
    pub last_ms: Option<i64>,
    pub last_tz: i32,
    /// Up to six most recent thumbnails, newest first.
    pub thumbs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub current: Option<String>,
}

#[derive(Debug)]
pub enum StoreError {
    NoSuchProject,
    NoSuchPhoto,
    EmptyName,
    DuplicateName,
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            StoreError::NoSuchProject => "That project no longer exists.",
            StoreError::NoSuchPhoto => "That photo is no longer in the project.",
            StoreError::EmptyName => "Give the project a name.",
            StoreError::DuplicateName => "A project with that name already exists.",
        })
    }
}

impl std::error::Error for StoreError {}

/// A project name made safe for a folder name: no path separators or reserved characters.
pub fn folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if "/\\:*?\"<>|".contains(c) || c.is_control() { ' ' } else { c })
        .collect();
    let squashed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = squashed.trim_matches('.').trim();
    let mut out: String = trimmed.chars().take(60).collect();
    if out.is_empty() {
        out = "Photos".into();
    }
    out
}

impl Store {
    pub fn load(path: &Path) -> Store {
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    /// Writes the store atomically (temp file, then rename), so a crash never leaves half a file.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self).expect("store serialises"))?;
        std::fs::rename(&tmp, path)
    }

    pub fn project(&self, id: &str) -> Result<&Project, StoreError> {
        self.projects.iter().find(|p| p.id == id).ok_or(StoreError::NoSuchProject)
    }

    fn project_mut(&mut self, id: &str) -> Result<&mut Project, StoreError> {
        self.projects.iter_mut().find(|p| p.id == id).ok_or(StoreError::NoSuchProject)
    }

    fn check_name(&self, name: &str, except: Option<&str>) -> Result<String, StoreError> {
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if name.is_empty() {
            return Err(StoreError::EmptyName);
        }
        let clash = self
            .projects
            .iter()
            .any(|p| Some(p.id.as_str()) != except && folder_name(&p.name).eq_ignore_ascii_case(&folder_name(&name)));
        if clash {
            return Err(StoreError::DuplicateName);
        }
        Ok(name.chars().take(80).collect())
    }

    pub fn create(&mut self, id: &str, name: &str, now_ms: i64) -> Result<&Project, StoreError> {
        let name = self.check_name(name, None)?;
        self.projects.push(Project { id: id.into(), name, created_ms: now_ms, photos: Vec::new() });
        self.current = Some(id.into());
        Ok(self.projects.last().unwrap())
    }

    pub fn rename(&mut self, id: &str, name: &str) -> Result<(), StoreError> {
        let name = self.check_name(name, Some(id))?;
        self.project_mut(id)?.name = name;
        Ok(())
    }

    /// Removes the project and returns its photos, so their app copies can be deleted.
    /// Photos already in the gallery stay there.
    pub fn delete(&mut self, id: &str) -> Result<Vec<Photo>, StoreError> {
        let pos = self.projects.iter().position(|p| p.id == id).ok_or(StoreError::NoSuchProject)?;
        let p = self.projects.remove(pos);
        if self.current.as_deref() == Some(id) {
            self.current = self.projects.iter().max_by_key(|p| p.last_ms()).map(|p| p.id.clone());
        }
        Ok(p.photos)
    }

    pub fn set_current(&mut self, id: &str) -> Result<(), StoreError> {
        self.project(id)?;
        self.current = Some(id.into());
        Ok(())
    }

    /// The current project, creating a first one if there is none.
    pub fn ensure_current(&mut self, new_id: &str, default_name: &str, now_ms: i64) -> &Project {
        let valid = self.current.as_deref().map(|c| self.projects.iter().any(|p| p.id == c)).unwrap_or(false);
        if !valid {
            if let Some(p) = self.projects.iter().max_by_key(|p| p.last_ms().max(Some(p.created_ms))) {
                self.current = Some(p.id.clone());
            } else {
                self.projects.push(Project {
                    id: new_id.into(),
                    name: default_name.into(),
                    created_ms: now_ms,
                    photos: Vec::new(),
                });
                self.current = Some(new_id.into());
            }
        }
        let cur = self.current.clone().unwrap();
        self.project(&cur).unwrap()
    }

    pub fn add_photo(&mut self, project: &str, photo: Photo) -> Result<(), StoreError> {
        let p = self.project_mut(project)?;
        p.photos.retain(|x| x.id != photo.id);
        p.photos.push(photo);
        p.photos.sort_by_key(|x| x.taken_ms);
        Ok(())
    }

    pub fn update_note(&mut self, project: &str, photo: &str, note: &str) -> Result<(), StoreError> {
        let p = self.project_mut(project)?;
        let ph = p.photos.iter_mut().find(|x| x.id == photo).ok_or(StoreError::NoSuchPhoto)?;
        ph.note = note.trim().to_string();
        Ok(())
    }

    pub fn delete_photo(&mut self, project: &str, photo: &str) -> Result<Photo, StoreError> {
        let p = self.project_mut(project)?;
        let pos = p.photos.iter().position(|x| x.id == photo).ok_or(StoreError::NoSuchPhoto)?;
        Ok(p.photos.remove(pos))
    }

    /// Projects for the list: the current one first, then by most recent activity.
    pub fn summaries(&self) -> Vec<ProjectSummary> {
        let mut v: Vec<&Project> = self.projects.iter().collect();
        v.sort_by_key(|p| {
            let current = self.current.as_deref() == Some(p.id.as_str());
            (!current, std::cmp::Reverse(p.last_ms().unwrap_or(p.created_ms)))
        });
        v.into_iter().map(|p| p.summary()).collect()
    }
}

impl Project {
    pub fn last_ms(&self) -> Option<i64> {
        self.photos.iter().map(|p| p.taken_ms).max()
    }

    pub fn summary(&self) -> ProjectSummary {
        let last = self.photos.iter().max_by_key(|p| p.taken_ms);
        ProjectSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            folder: folder_name(&self.name),
            count: self.photos.len(),
            created_ms: self.created_ms,
            last_ms: last.map(|p| p.taken_ms),
            last_tz: last.map(|p| p.tz_offset_min).unwrap_or(0),
            thumbs: self.photos.iter().rev().take(6).map(|p| p.thumb.clone()).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn photo(id: &str, t: i64) -> Photo {
        Photo {
            id: id.into(),
            taken_ms: t,
            tz_offset_min: 330,
            lat: Some(28.6),
            lon: Some(77.3),
            accuracy: Some(4.0),
            alt: None,
            heading: Some(10.0),
            address: "Sector 62".into(),
            note: String::new(),
            file: format!("photos/{id}.jpg"),
            thumb: format!("thumbs/{id}.jpg"),
            gallery: None,
            width: 1600,
            height: 1200,
        }
    }

    #[test]
    fn folder_names_are_safe() {
        assert_eq!(folder_name("Sector 62 / Block A: north?"), "Sector 62 Block A north");
        assert_eq!(folder_name("..."), "Photos");
        assert_eq!(folder_name("  "), "Photos");
        assert_eq!(folder_name(&"x".repeat(100)).len(), 60);
    }

    #[test]
    fn projects_and_photos() {
        let mut s = Store::default();
        assert_eq!(s.ensure_current("p0", "My site", 1).name, "My site");
        s.create("p1", "Sector 62 site", 2).unwrap();
        assert!(matches!(s.create("p2", "sector 62 SITE", 3), Err(StoreError::DuplicateName)));
        assert!(matches!(s.create("p2", "   ", 3), Err(StoreError::EmptyName)));
        assert_eq!(s.current.as_deref(), Some("p1"));

        s.add_photo("p1", photo("b", 20)).unwrap();
        s.add_photo("p1", photo("a", 10)).unwrap();
        s.add_photo("p1", photo("a", 10)).unwrap(); // same id: replaced, not duplicated
        assert_eq!(s.project("p1").unwrap().photos.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        s.update_note("p1", "a", "  north wall ").unwrap();
        assert_eq!(s.project("p1").unwrap().photos[0].note, "north wall");

        let sum = s.summaries();
        assert_eq!(sum[0].id, "p1");
        assert_eq!(sum[0].count, 2);
        assert_eq!(sum[0].thumbs, ["thumbs/b.jpg", "thumbs/a.jpg"]);
        assert_eq!(sum[0].last_ms, Some(20));

        s.rename("p1", "Sector 62 / Gate").unwrap();
        assert_eq!(s.project("p1").unwrap().summary().folder, "Sector 62 Gate");

        let gone = s.delete("p1").unwrap();
        assert_eq!(gone.len(), 2);
        assert_eq!(s.current.as_deref(), Some("p0"));
        assert!(s.delete_photo("p1", "a").is_err());
    }

    #[test]
    fn saves_and_loads() {
        let dir = std::env::temp_dir().join(format!("fieldstamp-test-{}", std::process::id()));
        let path = dir.join("store.json");
        let mut s = Store::default();
        s.create("p1", "Site", 5).unwrap();
        s.add_photo("p1", photo("a", 10)).unwrap();
        s.save(&path).unwrap();
        assert_eq!(Store::load(&path), s);
        assert_eq!(Store::load(&dir.join("missing.json")), Store::default());
        std::fs::remove_dir_all(dir).ok();
    }
}
