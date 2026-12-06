use std::{fs, io::ErrorKind, path::Path};

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

use crate::{
    settings::Plasma,
    storage::{Paths, read_json, stage_file, write_json},
    theme::{self, StudioConfig, TEMPLATES},
};

pub fn ensure_initial_backup(paths: &Paths, state: &Value) -> Result<()> {
    let path = paths.initial_backup();
    if path.try_exists()? {
        return Ok(());
    }
    let mut backup = snapshot(
        "initial-backup",
        "Ursprungszustand (Auto-Backup)",
        "Automatisch beim ersten Start von Plasma Studio gesichert.",
        state,
        None,
    )?;
    backup["isBackup"] = json!(true);
    let file = stage_file(&path, &serde_json::to_vec_pretty(&backup)?)?;
    if let Err(err) = file.persist_noclobber(&path)
        && err.error.kind() != ErrorKind::AlreadyExists
    {
        return Err(err.into());
    }
    Ok(())
}

pub fn list(paths: &Paths) -> Value {
    let mut snapshots: Vec<Value> = fs::read_dir(paths.presets())
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|ty| ty.is_file()))
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .filter_map(|entry| read_json(&entry.path()).ok())
        .filter(Value::is_object)
        .collect();
    snapshots.sort_by(|a, b| b["createdAt"].as_str().cmp(&a["createdAt"].as_str()));
    json!({
        "initialBackup": read_json::<Value>(&paths.initial_backup()).ok(),
        "userPresets": snapshots,
        "builtinPresets": builtins(),
    })
}

fn builtins() -> Vec<Value> {
    [
        (
            "builtin-compact-panel", "Kompaktes Panel",
            "Panel unten, 36 px, intelligentes Ausblenden mit Blur",
            "#3daee9", "plasma-breeze-dark",
            json!({
                "panel": { "position": "bottom", "height": 36, "autohide": "intel", "alignment": "fill" },
                "effects": { "blur": true },
            }),
        ),
        (
            "builtin-buttons-left", "Knöpfe links",
            "Fensterknöpfe links, Panel oben (40 px), Nordic Akzent",
            "#88c0d0", "nordic-frost",
            json!({
                "panel": { "position": "top", "height": 40, "autohide": "false" },
                "windows": { "buttonLayout": "XIA:" },
            }),
        ),
        (
            "builtin-minimal-focus", "Minimal Focus",
            "Schlanke Leiste, Blur und Wackel-Effekt aus",
            "#35c470", "emerald-focus",
            json!({
                "panel": { "position": "bottom", "height": 32, "autohide": "false" },
                "effects": { "blur": false, "wobbly": false },
            }),
        ),
    ].into_iter().map(|(id, name, description, accent, template, state)| {
        json!({
            "id": id, "name": name, "description": description, "accent": accent, "state": state,
            "builtin": true, "studioTheme": TEMPLATES.iter().find(|t| t.id == template).map(|t| &t.config),
        })
    }).collect()
}

fn now() -> Result<String> {
    Ok(glib::DateTime::now_utc()?.format_iso8601()?.into())
}

fn slug(name: &str) -> String {
    let mut result = String::new();
    let mut separator = false;
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_') {
            if separator && !result.is_empty() {
                result.push('-');
            }
            result.push(ch);
            separator = false;
        } else {
            separator = true;
        }
        if result.len() >= 48 {
            break;
        }
    }
    result.truncate(48);
    let trimmed = result.trim_matches('-');
    if trimmed.is_empty() {
        "snapshot".into()
    } else {
        trimmed.into()
    }
}

fn snapshot(
    id: &str,
    name: &str,
    description: &str,
    state: &Value,
    studio: Option<&StudioConfig>,
) -> Result<Value> {
    let mut legacy = state.clone();
    let panel = &state["panel"];
    legacy["panel"] = json!({
        "position": panel["position"], "height": panel["height"],
        "autohide": panel["autohide"], "alignment": panel["alignment"],
    });
    Ok(json!({
        "schemaVersion": 2, "id": id, "name": name.trim(), "description": description.trim(),
        "createdAt": now()?, "builtin": false, "fullState": state, "state": legacy, "studioTheme": studio,
    }))
}

fn store_new(paths: &Paths, base: &str, mut payload: Value) -> Result<Value> {
    for attempt in 0..10 {
        let id = if attempt == 0 {
            base.to_owned()
        } else {
            format!("{base}-{:x}-{attempt}", glib::real_time())
        };
        payload["id"] = json!(id);
        let path = paths.presets().join(format!("{id}.json"));
        let file = stage_file(&path, &serde_json::to_vec_pretty(&payload)?)?;
        match file.persist_noclobber(&path) {
            Ok(_) => return Ok(payload),
            Err(err) if err.error.kind() == ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err.into()),
        }
    }
    anyhow::bail!("Es konnte kein freier Dateiname für den Snapshot gefunden werden.")
}

pub fn create(paths: &Paths, name: &str, description: &str, state: &Value) -> Result<Value> {
    ensure!(
        !name.trim().is_empty(),
        "Bitte gib dem Snapshot einen Namen."
    );
    let studio = theme::list(paths)
        .into_iter()
        .find(|t| state["themes"]["colorScheme"] == t.theme_name);
    let id = slug(name);
    store_new(
        paths,
        &id,
        snapshot(&id, name, description, state, studio.as_ref())?,
    )
}

fn file_name(id: &str) -> Result<String> {
    ensure!(
        !id.is_empty()
            && id.len() <= 96
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
        "Ungültige Snapshot-ID."
    );
    Ok(format!("{id}.json"))
}

fn load(paths: &Paths, id: &str) -> Result<Value> {
    if id == "initial-backup" {
        return read_json(&paths.initial_backup());
    }
    if let Some(preset) = builtins().into_iter().find(|p| p["id"] == id) {
        return Ok(preset);
    }
    read_json(&paths.presets().join(file_name(id)?))
}

pub fn apply(paths: &Paths, plasma: &Plasma, id: &str) -> Result<Vec<String>> {
    let payload = load(paths, id)?;
    validate(&payload)?;
    let mut warnings = plasma.restore(&payload["fullState"], &payload["state"]);
    if !payload["studioTheme"].is_null() {
        let apply_theme = || -> Result<()> {
            let config = serde_json::from_value(payload["studioTheme"].clone())?;
            let theme = theme::save(paths, config)?;
            plasma.reload_theme(theme["themeName"].as_str())
        };
        if let Err(err) = apply_theme() {
            warnings.push(format!("Studio-Theme: {err:#}"));
        }
    }
    Ok(warnings)
}

fn validate(value: &Value) -> Result<()> {
    ensure!(
        ["state", "fullState", "studioTheme"]
            .into_iter()
            .any(|key| value[key].is_object()),
        "Datei enthält kein gültiges Plasma-Studio-Preset."
    );
    Ok(())
}

pub fn import(paths: &Paths, from: &Path) -> Result<Value> {
    let mut data: Value = read_json(from)?;
    validate(&data)?;
    let name = data["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| from.file_stem().and_then(|s| s.to_str()))
        .unwrap_or("Snapshot")
        .to_owned();
    data["name"] = json!(name);
    data["builtin"] = json!(false);
    if data["createdAt"].as_str().is_none() {
        data["createdAt"] = json!(now()?);
    }
    store_new(paths, &slug(&name), data)
}

pub fn export(paths: &Paths, id: &str, to: &Path) -> Result<()> {
    write_json(to, &load(paths, id)?)
}

pub fn delete(paths: &Paths, id: &str) -> Result<()> {
    ensure!(
        id != "initial-backup",
        "Das Ursprungs-Backup kann nicht gelöscht werden."
    );
    fs::remove_file(paths.presets().join(file_name(id)?)).context("Snapshot löschen")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_version_one_backup_is_not_overwritten() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths {
            home: temp.path().into(),
            config: temp.path().join("config"),
            thumb_cache: temp.path().join("cache"),
        };
        let old_backup = json!({ "id": "initial-backup", "state": { "panel": { "height": 40 } } });
        write_json(&paths.initial_backup(), &old_backup).unwrap();
        ensure_initial_backup(&paths, &json!({ "panel": { "height": 34 } })).unwrap();
        assert_eq!(list(&paths)["initialBackup"], old_backup);
    }

    #[test]
    fn new_snapshots_keep_full_and_legacy_panel_state_and_do_not_overwrite() {
        let temp = tempfile::tempdir().unwrap();
        let paths = Paths {
            home: temp.path().into(),
            config: temp.path().join("config"),
            thumb_cache: temp.path().join("cache"),
        };
        let state = json!({ "panel": { "height": 40, "rawHeight": ["1:40", "2:50"] } });
        let first = create(&paths, "Name", "", &state).unwrap();
        let second = create(&paths, "Name", "", &state).unwrap();
        assert_eq!(first["schemaVersion"], 2);
        assert_eq!(first["fullState"], state);
        assert!(first["state"]["panel"].get("rawHeight").is_none());
        assert_ne!(first["id"], second["id"]);
    }
}
