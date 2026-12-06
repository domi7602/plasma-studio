use std::{
    collections::{BTreeSet, HashMap},
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::LazyLock,
};

use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};

use crate::storage::Paths;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeEntry {
    name: String,
    path: PathBuf,
    is_user: bool,
    is_dark: bool,
    is_studio: bool,
    accent: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalogs {
    global_themes: Vec<ThemeEntry>,
    plasma_styles: Vec<ThemeEntry>,
    color_schemes: Vec<ThemeEntry>,
    window_decorations: Vec<ThemeEntry>,
    gtk_themes: Vec<ThemeEntry>,
    icons: Vec<ThemeEntry>,
    cursors: Vec<ThemeEntry>,
}

impl Catalogs {
    pub fn bootstrap(&self) -> Value {
        let mut catalogs = json!(self);
        catalogs["fonts"] = json!(system_fonts());
        catalogs
    }

    pub fn themes_only(&self) -> Value {
        json!(&self.color_schemes)
    }
}

pub fn scan(paths: &Paths) -> Catalogs {
    let global_themes = scan_dirs(
        &[
            (PathBuf::from("/usr/share/plasma/look-and-feel"), false),
            (
                paths.home.join(".local/share/plasma/look-and-feel"),
                true,
            ),
        ],
        |dir| dir.join("metadata.json").is_file() || dir.join("metadata.desktop").is_file(),
        |dir| metadata_name(dir).unwrap_or_default(),
    );

    let plasma_styles = scan_dirs(
        &[
            (PathBuf::from("/usr/share/plasma/desktoptheme"), false),
            (paths.home.join(".local/share/plasma/desktoptheme"), true),
        ],
        |dir| dir.join("metadata.json").is_file() || dir.join("metadata.desktop").is_file(),
        |dir| metadata_name(dir).unwrap_or_default(),
    );

    let color_schemes = scan_dirs(
        &[
            (PathBuf::from("/usr/share/color-schemes"), false),
            (paths.themes(), true),
        ],
        |dir| dir.extension().is_some_and(|ext| ext == "colors"),
        |dir| {
            dir.file_stem()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default()
        },
    );

    let window_decorations = scan_dirs(
        &[
            (PathBuf::from("/usr/share/aurorae/themes"), false),
            (paths.home.join(".local/share/aurorae/themes"), true),
        ],
        |dir| dir.join("metadata.json").is_file() || dir.join("metadata.desktop").is_file(),
        |dir| metadata_name(dir).unwrap_or_default(),
    );

    let mut gtk = HashMap::new();
    for (root, is_user) in [
        (PathBuf::from("/usr/share/themes"), false),
        (paths.home.join(".themes"), true),
        (paths.home.join(".local/share/themes"), true),
    ] {
        for dir in children(&root) {
            if dir.join("gtk-3.0").is_dir() || dir.join("gtk-4.0/gtk.css").is_file() {
                let info = entry(dir, is_user);
                gtk.insert(info.name.clone(), info);
            }
        }
    }

    let mut icons = HashMap::new();
    let mut cursors = HashMap::new();
    for (root, is_user) in [
        (PathBuf::from("/usr/share/icons"), false),
        (paths.home.join(".icons"), true),
        (paths.home.join(".local/share/icons"), true),
    ] {
        for dir in children(&root) {
            let info = entry(dir, is_user);
            if info.path.join("cursors").is_dir() {
                let mut cursor = info.clone();
                let name = cursor.name.to_lowercase();
                cursor.is_dark = ["dark", "classic", "black"]
                    .iter()
                    .any(|needle| name.contains(needle));
                cursors.insert(cursor.name.clone(), cursor);
            }
            if !matches!(
                info.name.as_str(),
                "default" | "hicolor" | "locolor" | "LoginIcons"
            ) && fs::read_to_string(info.path.join("index.theme"))
                .is_ok_and(|text| DIRECTORIES.is_match(&text))
            {
                icons.insert(info.name.clone(), info);
            }
        }
    }

    Catalogs {
        global_themes: sorted(global_themes),
        plasma_styles: sorted(plasma_styles),
        color_schemes: sorted(color_schemes),
        window_decorations: sorted(window_decorations),
        gtk_themes: sorted(gtk),
        icons: sorted(icons),
        cursors: sorted(cursors),
    }
}

fn scan_dirs(
    roots: &[(PathBuf, bool)],
    keep: impl Fn(&Path) -> bool,
    name: impl Fn(&Path) -> String,
) -> HashMap<String, ThemeEntry> {
    let mut entries = HashMap::new();
    for (root, is_user) in roots {
        for dir in children(root) {
            if keep(&dir) {
                let mut info = entry(dir, *is_user);
                let display = name(&info.path);
                if !display.is_empty() {
                    info.name = display;
                }
                entries.insert(info.name.clone(), info);
            }
        }
    }
    entries
}

fn metadata_name(dir: &Path) -> Option<String> {
    let json = fs::read_to_string(dir.join("metadata.json")).ok()?;
    let value: Value = serde_json::from_str(&json).ok()?;
    value["KPlugin"]["Name"]
        .as_str()
        .or_else(|| value["Name"].as_str())
        .map(str::to_owned)
}

fn children(root: &Path) -> Vec<PathBuf> {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| !name.starts_with('.'))
        })
        .filter_map(|entry| {
            entry
                .file_type()
                .ok()
                .filter(|ty| ty.is_dir() || ty.is_symlink())
                .map(|_| entry.path())
        })
        .collect()
}

fn entry(path: PathBuf, is_user: bool) -> ThemeEntry {
    let name = path
        .file_stem()
        .or_else(|| path.file_name())
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let scheme = fs::read_to_string(&path).ok();
    let is_studio = scheme.as_deref().is_some_and(|text| {
        text.lines().any(|line| line.trim() == "X-Plasma-Studio=true")
    });
    let is_dark = scheme.as_deref().map_or_else(
        || name.to_lowercase().contains("dark"),
        |text| background_is_dark(text),
    );
    let accent = accent(&path, &name, scheme.as_deref());
    ThemeEntry {
        name,
        path,
        is_user,
        is_dark,
        is_studio,
        accent,
    }
}

fn background_is_dark(content: &str) -> bool {
    let Some(value) = value_in_group(content, "Colors:Window", "BackgroundNormal") else {
        return false;
    };
    let channels: Vec<f64> = value
        .split(',')
        .filter_map(|channel| channel.trim().parse::<f64>().ok())
        .collect();
    channels.len() == 3
        && (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) < 128.0
}

fn value_in_group(content: &str, group: &str, key: &str) -> Option<String> {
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

fn sorted(entries: HashMap<String, ThemeEntry>) -> Vec<ThemeEntry> {
    let mut items: Vec<_> = entries.into_values().collect();
    items.sort_by_cached_key(|entry| {
        (
            !entry.is_studio,
            !entry.is_user,
            entry.name.to_lowercase(),
            entry.name.clone(),
        )
    });
    items
}

static DIRECTORIES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^Directories\s*=\s*\S+").unwrap());

fn accent(path: &Path, name: &str, scheme: Option<&str>) -> String {
    if let Some(scheme) = scheme {
        for (group, key) in [
            ("Colors:Selection", "BackgroundNormal"),
            ("General", "AccentColor"),
            ("Colors:Button", "DecorationFocus"),
        ] {
            if let Some(value) = value_in_group(scheme, group, key)
                && let Some(hex) = rgb_hex(&value)
            {
                return hex;
            }
        }
    }
    let defaults = fs::read_to_string(path.join("defaults")).ok();
    if let Some(defaults) = defaults
        && let Some(scheme) = value_in_group(&defaults, "kdeglobals", "ColorScheme")
    {
        for root in [
            PathBuf::from("/usr/share/color-schemes"),
            glib::user_data_dir().join("color-schemes"),
        ] {
            let candidate = root.join(format!("{scheme}.colors"));
            if let Ok(text) = fs::read_to_string(&candidate)
                && let Some(value) = value_in_group(&text, "Colors:Selection", "BackgroundNormal")
                && let Some(hex) = rgb_hex(&value)
            {
                return hex;
            }
        }
    }
    let lower = name.to_lowercase();
    let fallback = [
        ("red", "#e82127"),
        ("nord", "#88c0d0"),
        ("emerald", "#35c470"),
        ("blue", "#0c75de"),
        ("purple", "#8c5dd9"),
        ("orange", "#ff7139"),
    ];
    fallback
        .into_iter()
        .find(|(key, _)| lower.contains(key))
        .map_or("#3daee9", |(_, color)| color)
        .into()
}

fn rgb_hex(value: &str) -> Option<String> {
    let channels: Vec<u8> = value
        .split(',')
        .map(|channel| channel.trim().parse::<u8>().ok())
        .collect::<Option<Vec<_>>>()?;
    (channels.len() == 3).then(|| format!("#{:02x}{:02x}{:02x}", channels[0], channels[1], channels[2]))
}

fn system_fonts() -> Vec<String> {
    if let Ok(output) = Command::new("fc-list").args([":", "family"]).output()
        && output.status.success()
    {
        return String::from_utf8_lossy(&output.stdout)
            .split([',', '\n'])
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('.'))
            .map(str::to_owned)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
    }
    [
        "Noto Sans",
        "Inter",
        "DejaVu Sans",
        "Liberation Sans",
        "Monospace",
    ]
    .map(str::to_owned)
    .to_vec()
}

pub fn system_info(paths: &Paths) -> Value {
    let version = Command::new("plasmashell")
        .arg("--version")
        .output()
        .ok()
        .filter(|result| result.status.success())
        .and_then(|result| String::from_utf8(result.stdout).ok());
    json!({
        "desktopVersion": version.as_deref().map(str::trim).filter(|v| !v.is_empty()).unwrap_or("KDE Plasma"),
        "desktop": "KDE Plasma",
        "hostname": glib::host_name().as_str(),
        "user": glib::user_name().to_string_lossy(),
        "themesDir": paths.themes(),
    })
}
