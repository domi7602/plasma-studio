use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

use crate::{
    catalogs, presets,
    settings::Plasma,
    storage::Paths,
    theme::{self, StudioConfig},
    wallpapers::{self, Images},
    worker::Worker,
};

#[derive(Deserialize)]
#[serde(
    tag = "method",
    content = "args",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    Bootstrap,
    GetState,
    SetSetting {
        key: String,
        value: Value,
    },
    ReloadTheme {
        theme_name: Option<String>,
    },
    RescanThemes,
    PreviewStudioCss {
        config: Box<StudioConfig>,
    },
    ApplyStudioTheme {
        config: Box<StudioConfig>,
        apply_now: bool,
    },
    DeleteStudioTheme {
        theme_name: String,
    },
    OpenThemesFolder,
    ListWallpapers,
    PickWallpaperFolder,
    RemoveWallpaperFolder {
        dir_path: PathBuf,
    },
    PickWallpaperImage,
    ListPresets,
    CreateSnapshot {
        name: String,
        description: String,
    },
    ApplyPreset {
        id: String,
    },
    DeletePreset {
        id: String,
    },
    ImportPreset,
    ExportPreset {
        id: String,
        suggested_name: Option<String>,
    },
    Minimize,
    ToggleMaximize,
    DragWindow,
    Close,
    CopyText {
        text: String,
    },
}

pub struct Backend {
    paths: Paths,
    settings: Plasma,
    images: Images,
}

impl Backend {
    pub fn spawn(paths: Paths, images: Images) -> Result<Worker<Self>> {
        Worker::new("plasma-settings", move || Self {
            paths,
            settings: Plasma::new(),
            images,
        })
    }

    fn state(&self) -> Value {
        let state = self.settings.state();
        self.images
            .set_wallpaper(state["background"]["pictureUri"].as_str());
        state
    }

    fn bootstrap(&self) -> Result<Value> {
        let state = self.state();
        presets::ensure_initial_backup(&self.paths, &state)?;
        Ok(json!({
            "state": state,
            "catalogs": catalogs::scan(&self.paths).bootstrap(),
            "studio": {
                "defaultConfig": StudioConfig::default(),
                "templates": &*theme::TEMPLATES,
                "savedThemes": theme::list(&self.paths),
            },
            "presets": presets::list(&self.paths),
            "sysInfo": catalogs::system_info(&self.paths),
        }))
    }

    fn studio_update(&self, mut response: Value) -> Value {
        response["colorSchemes"] = catalogs::scan(&self.paths).themes_only();
        response["savedStudioThemes"] = json!(theme::list(&self.paths));
        response
    }

    pub fn handle(&self, request: Request) -> Result<Value> {
        Ok(match request {
            Request::Bootstrap => self.bootstrap()?,
            Request::GetState => self.state(),
            Request::SetSetting { key, value } => {
                self.settings.set(&key, &value)?;
                self.state()
            }
            Request::ReloadTheme { theme_name } => {
                self.settings.reload_theme(theme_name.as_deref())?;
                json!(true)
            }
            Request::RescanThemes => {
                let mut catalog = json!(catalogs::scan(&self.paths));
                catalog["savedStudioThemes"] = json!(theme::list(&self.paths));
                catalog
            }
            Request::PreviewStudioCss { config } => json!(theme::preview_scheme(*config)?),
            Request::ApplyStudioTheme { config, apply_now } => {
                let result = theme::save(&self.paths, *config)?;
                if apply_now {
                    self.settings.reload_theme(result["themeName"].as_str())?;
                }
                self.studio_update(json!({ "result": result, "state": self.state() }))
            }
            Request::DeleteStudioTheme { theme_name } => {
                theme::delete(&self.paths, &theme_name)?;
                self.studio_update(json!({}))
            }
            Request::OpenThemesFolder => {
                fs::create_dir_all(self.paths.themes())?;
                let uri = Url::from_directory_path(self.paths.themes())
                    .map_err(|_| anyhow::anyhow!("Ungültiger Theme-Ordner."))?;
                gio::AppInfo::launch_default_for_uri(uri.as_str(), None::<&gio::AppLaunchContext>)?;
                json!(true)
            }
            Request::ListWallpapers => wallpapers::list(&self.paths, &self.images)?,
            Request::RemoveWallpaperFolder { dir_path } => {
                wallpapers::change_folder(&self.paths, &dir_path, false)?;
                wallpapers::list(&self.paths, &self.images)?
            }
            Request::ListPresets => presets::list(&self.paths),
            Request::CreateSnapshot { name, description } => {
                let created = presets::create(&self.paths, &name, &description, &self.state())?;
                json!({ "created": created, "list": presets::list(&self.paths) })
            }
            Request::ApplyPreset { id } => {
                let warnings = presets::apply(&self.paths, &self.settings, &id)?;
                self.studio_update(json!({ "state": self.state(), "warnings": warnings }))
            }
            Request::DeletePreset { id } => {
                presets::delete(&self.paths, &id)?;
                presets::list(&self.paths)
            }
            _ => bail!("Diese Funktion benötigt das App-Fenster."),
        })
    }

    pub fn add_wallpaper_folder(&self, path: &Path) -> Result<Value> {
        wallpapers::change_folder(&self.paths, path, true)?;
        wallpapers::list(&self.paths, &self.images)
    }

    pub fn choose_wallpaper(&self, path: &Path) -> Result<Value> {
        let uri = wallpapers::uri_for_wallpaper(path)?;
        self.handle(Request::SetSetting {
            key: "background.pictureUri".into(),
            value: json!(uri),
        })
    }

    pub fn import_preset(&self, path: &Path) -> Result<Value> {
        let imported = presets::import(&self.paths, path)?;
        Ok(json!({ "imported": imported, "list": presets::list(&self.paths) }))
    }

    pub fn export_preset(&self, id: &str, path: &Path) -> Result<Value> {
        presets::export(&self.paths, id, path)?;
        Ok(json!(true))
    }
}
