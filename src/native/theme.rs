use std::{
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::storage::{Paths, write_file, write_json};

const STUDIO_MARKER: &str = "X-Plasma-Studio=true";
const BASE_ACCENT: [u8; 3] = [61, 174, 233];

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StudioConfig {
    pub theme_name: String,
    base_variant: String,
    accent_color: String,
}

impl Default for StudioConfig {
    fn default() -> Self {
        Self {
            theme_name: "Plasma-Studio-Custom".into(),
            base_variant: "dark".into(),
            accent_color: "#3daee9".into(),
        }
    }
}

#[derive(Deserialize, Serialize)]
pub struct Template {
    pub id: String,
    pub label: String,
    pub description: String,
    pub config: StudioConfig,
}

pub static TEMPLATES: LazyLock<Vec<Template>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("studio-templates.json"))
        .expect("Die Theme-Vorlagen müssen gültig sein")
});

pub fn sanitize_theme_name(name: &str) -> Result<String> {
    let allowed: String = name
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-'))
        .collect();
    let name: String = allowed
        .split_ascii_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .chars()
        .take(48)
        .collect();
    ensure!(
        !name.starts_with('.'),
        "Theme-Name darf nicht mit einem Punkt beginnen."
    );
    Ok(if name.is_empty() {
        StudioConfig::default().theme_name
    } else {
        name
    })
}

impl StudioConfig {
    fn normalized(mut self) -> Self {
        if let Some((r, g, b)) = rgb(&self.accent_color) {
            self.accent_color = format!("#{r:02x}{g:02x}{b:02x}");
        } else {
            self.accent_color = Self::default().accent_color;
        }
        if !matches!(self.base_variant.as_str(), "light" | "dark") {
            self.base_variant = "dark".into();
        }
        self
    }

    fn base_scheme(&self) -> PathBuf {
        let name = if self.base_variant == "light" {
            "BreezeLight"
        } else {
            "BreezeDark"
        };
        Path::new("/usr/share/color-schemes").join(format!("{name}.colors"))
    }
}

fn rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let digits = hex.strip_prefix('#')?;
    if !matches!(digits.len(), 3 | 6) || !digits.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let num = u32::from_str_radix(digits, 16).ok()?;
    if digits.len() == 3 {
        return Some((
            ((num >> 8) * 17) as u8,
            (((num >> 4) & 15) * 17) as u8,
            ((num & 15) * 17) as u8,
        ));
    }
    Some(((num >> 16) as u8, (num >> 8) as u8, num as u8))
}

fn scheme_value(content: &str, group: &str, key: &str) -> Option<String> {
    let mut current = String::new();
    for line in content.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            current = line[1..line.len() - 1].to_owned();
            continue;
        }
        if current == group
            && let Some((name, value)) = line.split_once('=')
            && name.trim() == key
        {
            return Some(value.trim().to_owned());
        }
    }
    None
}

fn build_scheme(cfg: &StudioConfig) -> Result<String> {
    let scheme = fs::read_to_string(cfg.base_scheme()).with_context(|| {
        format!(
            "Basis-Farbplan {} fehlt.",
            cfg.base_scheme().display()
        )
    })?;
    let (r, g, b) = rgb(&cfg.accent_color).expect("normalisierte Akzentfarbe");
    let base = format!("{}, {}, {}", BASE_ACCENT[0], BASE_ACCENT[1], BASE_ACCENT[2]);
    let base_compact = format!("{},{},{}", BASE_ACCENT[0], BASE_ACCENT[1], BASE_ACCENT[2]);
    let replacement = format!("{r}, {g}, {b}");
    let replacement_compact = format!("{r},{g},{b}");
    let mut lines: Vec<String> = Vec::new();
    let mut in_general = false;
    for line in scheme.lines() {
        if line.trim() == "[General]" {
            in_general = true;
            lines.push(line.to_owned());
            continue;
        }
        if line.trim().starts_with('[') {
            in_general = false;
        }
        if in_general {
            if line.trim().starts_with("Name=") {
                lines.push(format!("Name={}", cfg.theme_name));
                continue;
            }
            if line.trim().starts_with("ColorScheme=") {
                lines.push(format!("ColorScheme={}", cfg.theme_name));
                continue;
            }
        }
        lines.push(
            line.replace(&base_compact, &replacement_compact)
                .replace(&base, &replacement),
        );
    }
    let mut scheme = lines.join("\n");
    scheme.push_str(&format!("\n{STUDIO_MARKER}\n"));
    Ok(scheme)
}

pub fn preview_scheme(config: StudioConfig) -> Result<String> {
    let cfg = config.normalized();
    build_scheme(&cfg)
}

pub fn save(paths: &Paths, config: StudioConfig) -> Result<Value> {
    let mut cfg = config.normalized();
    cfg.theme_name = sanitize_theme_name(&cfg.theme_name)?;
    let scheme = build_scheme(&cfg)?;
    fs::create_dir_all(paths.themes())?;
    let target = paths.themes().join(format!("{}.colors", cfg.theme_name));
    write_file(&target, scheme.as_bytes())?;
    let metadata = paths
        .config
        .join("studio")
        .join(format!("{}.json", cfg.theme_name));
    write_json(&metadata, &cfg)?;
    Ok(json!({
        "themeName": cfg.theme_name,
        "cssPath": target,
        "config": cfg,
    }))
}

pub fn list(paths: &Paths) -> Vec<StudioConfig> {
    let mut configs: Vec<_> = fs::read_dir(paths.themes())
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.path().file_stem()?.to_string_lossy().into_owned();
            if !entry.path().extension().is_some_and(|ext| ext == "colors") {
                return None;
            }
            let content = fs::read_to_string(entry.path()).ok()?;
            if !content.lines().any(|line| line.trim() == STUDIO_MARKER) {
                return None;
            }
            let accent = scheme_value(&content, "Colors:Selection", "BackgroundNormal")
                .and_then(|value| {
                    let parts: Vec<u8> = value
                        .split(',')
                        .filter_map(|part| part.trim().parse().ok())
                        .collect();
                    (parts.len() == 3)
                        .then(|| format!("#{:02x}{:02x}{:02x}", parts[0], parts[1], parts[2]))
                })
                .unwrap_or_else(|| StudioConfig::default().accent_color);
            let background = scheme_value(&content, "Colors:Window", "BackgroundNormal")
                .unwrap_or_default();
            let channels: Vec<f64> = background
                .split(',')
                .filter_map(|part| part.trim().parse().ok())
                .collect();
            let dark = channels.len() != 3
                || (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) < 128.0;
            Some(StudioConfig {
                theme_name: name,
                base_variant: if dark { "dark".into() } else { "light".into() },
                accent_color: accent,
            })
        })
        .collect();
    configs.sort_by(|a, b| a.theme_name.cmp(&b.theme_name));
    configs
}

pub fn delete(paths: &Paths, name: &str) -> Result<()> {
    let safe_name = sanitize_theme_name(name)?;
    ensure!(safe_name == name, "Ungültiger Theme-Name.");
    let target = paths.themes().join(format!("{name}.colors"));
    ensure!(target.is_file(), "Theme wurde nicht gefunden.");
    fs::remove_file(&target)?;
    let _ = fs::remove_file(
        paths
            .config
            .join("studio")
            .join(format!("{name}.json")),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn studio_themes_cannot_resolve_to_parent_directories() {
        for name in [".", "..", "../BreezeDark"] {
            assert!(sanitize_theme_name(name).is_err());
        }
        assert_eq!(sanitize_theme_name("Mein Theme!").unwrap(), "Mein-Theme");
    }

    #[test]
    fn generated_schemes_replace_the_breeze_accent() {
        let cfg = StudioConfig {
            theme_name: "Test".into(),
            accent_color: "#ff0000".into(),
            ..Default::default()
        }
        .normalized();
        let scheme = build_scheme(&cfg).unwrap();
        assert!(scheme.contains("Name=Test"));
        assert!(scheme.contains("255,0,0"));
        assert!(scheme.contains(STUDIO_MARKER));
    }
}
