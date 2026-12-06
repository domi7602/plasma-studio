use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};
use serde::{Serialize, de::DeserializeOwned};
use tempfile::NamedTempFile;

#[derive(Clone)]
pub struct Paths {
    pub home: PathBuf,
    pub config: PathBuf,
    pub thumb_cache: PathBuf,
}

impl Paths {
    pub fn new() -> Self {
        let home = glib::home_dir();
        Self {
            config: home.join(".config/plasma-studio"),
            thumb_cache: glib::user_cache_dir().join("plasma-studio/wallpaper-thumbs"),
            home,
        }
    }

    pub fn themes(&self) -> PathBuf {
        self.home.join(".local/share/color-schemes")
    }

    pub fn initial_backup(&self) -> PathBuf {
        self.config.join("initial-backup.json")
    }

    pub fn presets(&self) -> PathBuf {
        self.config.join("presets")
    }
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let bytes = fs::read(path).with_context(|| format!("{} lesen", path.display()))?;
    serde_json::from_slice(&bytes).with_context(|| format!("Ungültiges JSON: {}", path.display()))
}

pub fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    write_file(path, &serde_json::to_vec_pretty(value)?)
}

pub fn stage_file(path: &Path, bytes: &[u8]) -> Result<NamedTempFile> {
    let parent = path
        .parent()
        .context("Die Datei hat keinen übergeordneten Ordner.")?;
    fs::create_dir_all(parent)?;
    let mut file = NamedTempFile::new_in(parent)?;
    file.write_all(bytes)?;
    Ok(file)
}

pub fn write_file(path: &Path, bytes: &[u8]) -> Result<()> {
    stage_file(path, bytes)?
        .persist(path)
        .with_context(|| format!("{} speichern", path.display()))?;
    Ok(())
}
