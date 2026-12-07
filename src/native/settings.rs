use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

const PANEL_STATE_SCRIPT: &str = r#"
var p = panels()[0];
print(JSON.stringify({
  location: p.location,
  height: p.height,
  hiding: p.hiding,
  alignment: p.alignment,
}));
"#;

enum DefaultValue {
    Text(&'static str),
    Flag(bool),
    Integer(i64),
}

use DefaultValue::*;

struct Setting {
    field: &'static str,
    file: &'static str,
    group: &'static str,
    key: &'static str,
    default: DefaultValue,
}

macro_rules! setting {
    ($field:literal, $file:expr, $group:literal, $key:literal, $default:expr) => {
        Setting {
            field: $field,
            file: $file,
            group: $group,
            key: $key,
            default: $default,
        }
    };
}

const FONT_DEFAULT: &str = "Noto Sans,10,-1,0,400,0,0,0,0,0,0,0,0,0,0,1";

// Keep reads, individual changes and snapshot restore on the same list of keys.
#[rustfmt::skip]
const SETTINGS: &[Setting] = &[
    // Themes
    setting!("themes.global", "kdeglobals", "KDE", "LookAndFeelPackage", Text("org.kde.breeze.desktop")),
    setting!("themes.colorScheme", "kdeglobals", "General", "ColorScheme", Text("BreezeDark")),
    setting!("themes.plasmaStyle", "plasmarc", "Theme", "name", Text("default")),
    setting!("themes.icon", "kdeglobals", "Icons", "Theme", Text("breeze-dark")),
    setting!("themes.cursor", "kcminputrc", "Mouse", "cursorTheme", Text("breeze_cursors")),
    setting!("themes.cursorSize", "kcminputrc", "Mouse", "cursorSize", Integer(24)),
    setting!("themes.windowDecoration", "kwinrc", "org.kde.kdecoration2", "theme", Text("Breeze")),
    setting!("themes.gtk", "gtk-3.0/settings.ini", "Settings", "gtk-theme-name", Text("Breeze")),
    // Fonts
    setting!("fonts.interface", "kdeglobals", "General", "font", Text(FONT_DEFAULT)),
    setting!("fonts.menu", "kdeglobals", "General", "menuFont", Text(FONT_DEFAULT)),
    setting!("fonts.toolbar", "kdeglobals", "General", "toolBarFont", Text(FONT_DEFAULT)),
    setting!("fonts.titlebar", "kdeglobals", "WM", "activeFont", Text(FONT_DEFAULT)),
    setting!("fonts.desktop", "kdeglobals", "General", "desktopFont", Text(FONT_DEFAULT)),
    setting!("fonts.small", "kdeglobals", "General", "smallestReadableFont", Text(FONT_DEFAULT)),
    // Interface
    setting!("interface.singleClick", "kdeglobals", "KDE", "SingleClick", Flag(true)),
    // Windows
    setting!("windows.focusMode", "kwinrc", "Windows", "FocusPolicy", Text("ClickToFocus")),
    setting!("windows.numWorkspaces", "kwinrc", "Desktops", "Number", Integer(1)),
    setting!("windows.altTabStyle", "kwinrc", "TabBox", "Layout", Text("thumbnail")),
    // Effects
    setting!("effects.compositing", "kwinrc", "Compositing", "Enabled", Flag(true)),
    setting!("effects.blur", "kwinrc", "Plugins", "blurEnabled", Flag(true)),
    setting!("effects.wobbly", "kwinrc", "Plugins", "wobblywindowsEnabled", Flag(true)),
    setting!("effects.magicLamp", "kwinrc", "Plugins", "magiclampEnabled", Flag(true)),
    setting!("effects.dimInactive", "kwinrc", "Plugins", "diminactiveEnabled", Flag(false)),
    setting!("effects.slidingPopups", "kwinrc", "Plugins", "slidingpopupsEnabled", Flag(true)),
];

pub struct Plasma;

impl Plasma {
    pub fn new() -> Self {
        Self
    }

    fn value(&self, setting: &Setting) -> Option<String> {
        read_value(setting.file, setting.group, setting.key)
    }

    pub fn state(&self) -> Value {
        let mut state = json!({});
        for setting in SETTINGS {
            let (section, name) = setting.field.split_once('.').unwrap();
            state[section][name] = setting.decode(self.value(setting).as_deref());
        }
        state["panel"] = panel_state();
        state["windows"]["buttonLayout"] = json!(button_layout());
        state["background"] = json!({ "pictureUri": wallpaper_uri() });
        state
    }

    pub fn set(&self, key: &str, value: &Value) -> Result<()> {
        if key.starts_with("panel.") {
            return set_panel(key, value);
        }
        match key {
            "windows.buttonLayout" => return set_button_layout(text(value)?),
            "background.pictureUri" => return set_wallpaper(text(value)?),
            _ => {}
        }

        let setting = SETTINGS
            .iter()
            .find(|setting| setting.field == key)
            .with_context(|| format!("Unbekannte Einstellung: {key}"))?;
        let encoded = setting.encode(value)?;
        write_value(setting.file, setting.group, setting.key, &encoded)?;
        if setting.field == "themes.gtk" {
            write_value("gtk-4.0/settings.ini", setting.group, setting.key, &encoded)?;
        }
        apply_live(key, &encoded);
        Ok(())
    }

    pub fn reload_theme(&self, name: Option<&str>) -> Result<()> {
        let scheme = name
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .or_else(|| read_value("kdeglobals", "General", "ColorScheme"))
            .unwrap_or_else(|| "BreezeDark".into());
        run("plasma-apply-colorscheme", &[scheme.as_str()]).context("Farbplan anwenden")?;
        Ok(())
    }

    pub fn restore(&self, full: &Value, legacy: &Value) -> Vec<String> {
        restore_with(full, legacy, |key, value| self.set(key, value))
    }
}

impl Setting {
    fn decode(&self, value: Option<&str>) -> Value {
        let value = value.unwrap_or_default();
        match self.default {
            Text(default) => {
                if self.field.starts_with("fonts.") {
                    json!(decode_font(value, default))
                } else {
                    json!(if value.is_empty() { default } else { value })
                }
            }
            Flag(default) => json!(match value {
                "true" => true,
                "false" => false,
                _ => default,
            }),
            Integer(default) => json!(value.parse::<i64>().unwrap_or(default)),
        }
    }

    fn encode(&self, value: &Value) -> Result<String> {
        Ok(match self.default {
            Text(_) => {
                let text = text(value)?;
                if self.field.starts_with("fonts.") {
                    encode_font(self.file, self.group, self.key, text)
                } else {
                    text.to_owned()
                }
            }
            Flag(_) => {
                if value.as_bool().context("Ein-/Aus-Wert erwartet.")? {
                    "true".into()
                } else {
                    "false".into()
                }
            }
            Integer(_) => integer(value)?.to_string(),
        })
    }
}

fn config_path(file: &str) -> PathBuf {
    glib::user_config_dir().join(file)
}

fn read_value(file: &str, group: &str, key: &str) -> Option<String> {
    let content = fs::read_to_string(config_path(file)).ok()?;
    parse_ini(&content).get(group)?.get(key).cloned()
}

fn write_value(file: &str, group: &str, key: &str, value: &str) -> Result<()> {
    let path = config_path(file);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    run(
        "kwriteconfig6",
        &[
            "--file",
            path.to_str().context("Ungültiger Konfigurationspfad.")?,
            "--group",
            group,
            "--key",
            key,
            "--notify",
            value,
        ],
    )
    .with_context(|| format!("{file}: {group}/{key} schreiben"))?;
    Ok(())
}

fn run(program: &str, args: &[&str]) -> Result<()> {
    let output = Command::new(program)
        .args(args)
        .output()
        .with_context(|| format!("{program} konnte nicht gestartet werden."))?;
    ensure!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}

fn parse_ini(content: &str) -> HashMap<String, HashMap<String, String>> {
    let mut groups: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut current = String::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            current = line[1..line.len() - 1].to_owned();
            groups.entry(current.clone()).or_default();
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            groups
                .entry(current.clone())
                .or_default()
                .insert(key.trim().to_owned(), value.trim().replace("\\$", "$"));
        }
    }
    groups
}

fn qdbus(args: &[&str]) -> Result<String> {
    let output = Command::new("qdbus6")
        .args(args)
        .output()
        .context("qdbus6 konnte nicht gestartet werden.")?;
    ensure!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn run_script(script: &str) -> Result<String> {
    qdbus(&[
        "org.kde.plasmashell",
        "/PlasmaShell",
        "org.kde.PlasmaShell.evaluateScript",
        script,
    ])
}

fn panel_state() -> Value {
    let reply = run_script(PANEL_STATE_SCRIPT)
        .ok()
        .and_then(|reply| serde_json::from_str::<Value>(&reply).ok())
        .unwrap_or_else(|| json!({}));
    let hiding = match reply["hiding"].as_str().unwrap_or("none") {
        "autohide" => "true",
        "dock" => "intel",
        _ => "false",
    };
    json!({
        "position": reply["location"].as_str().unwrap_or("bottom"),
        "height": reply["height"].as_i64().unwrap_or(44),
        "autohide": hiding,
        "alignment": reply["alignment"].as_str().unwrap_or("fill"),
    })
}

fn set_panel(key: &str, value: &Value) -> Result<()> {
    let script = match key {
        "panel.position" => {
            let position = text(value)?;
            ensure!(
                matches!(position, "bottom" | "top" | "left" | "right"),
                "Ungültige Leistenposition."
            );
            format!("panels()[0].location = '{position}';")
        }
        "panel.height" => {
            let height = integer(value)?.clamp(20, 96);
            format!("panels()[0].height = {height};")
        }
        "panel.autohide" => {
            let hiding = match text(value)? {
                "false" => "none",
                "true" => "autohide",
                "intel" => "dock",
                mode => bail!("Ungültiger Ausblendmodus: {mode}"),
            };
            format!("panels()[0].hiding = '{hiding}';")
        }
        "panel.alignment" => {
            let alignment = text(value)?;
            ensure!(
                matches!(alignment, "fill" | "left" | "center" | "right"),
                "Ungültige Ausrichtung."
            );
            format!("panels()[0].alignment = '{alignment}';")
        }
        other => bail!("Unbekannte Leisteneinstellung: {other}"),
    };
    run_script(&script)?;
    Ok(())
}

fn button_layout() -> String {
    let left = read_value("kwinrc", "org.kde.kdecoration2", "ButtonsOnLeft")
        .unwrap_or_else(|| "MS".into());
    let right = read_value("kwinrc", "org.kde.kdecoration2", "ButtonsOnRight")
        .unwrap_or_else(|| "IAX".into());
    format!("{left}:{right}")
}

fn set_button_layout(layout: &str) -> Result<()> {
    let (left, right) = layout
        .split_once(':')
        .context("Format links:rechts erwartet.")?;
    ensure!(
        left.bytes()
            .chain(right.bytes())
            .all(|c| c.is_ascii_uppercase()),
        "Ungültige Fensterknopf-Belegung."
    );
    write_value("kwinrc", "org.kde.kdecoration2", "ButtonsOnLeft", left)?;
    write_value("kwinrc", "org.kde.kdecoration2", "ButtonsOnRight", right)?;
    apply_live("themes.windowDecoration", "");
    Ok(())
}

fn wallpaper_uri() -> String {
    fs::read_to_string(config_path("plasma-org.kde.plasma.desktop-appletsrc"))
        .map(|content| wallpaper_from_content(&content))
        .unwrap_or_default()
}

fn wallpaper_from_content(content: &str) -> String {
    let groups = parse_ini(content);
    let prefix = "Containments][";
    let desktop_ids: Vec<&str> = groups
        .iter()
        .filter(|(group, values)| {
            group.starts_with(prefix)
                && !group[prefix.len()..].contains(']')
                && values.get("formfactor").is_some_and(|value| value == "0")
        })
        .map(|(group, _)| &group[prefix.len()..])
        .collect();
    for id in &desktop_ids {
        let wanted = format!("{prefix}{id}][Wallpaper][org.kde.image][General");
        if let Some(image) = groups.get(&wanted).and_then(|values| values.get("Image"))
            && !image.is_empty()
        {
            return image.clone();
        }
    }
    groups
        .into_iter()
        .filter(|(group, _)| group.contains("[Wallpaper][org.kde.image][General"))
        .find_map(|(_, values)| {
            values
                .get("Image")
                .filter(|image| !image.is_empty())
                .cloned()
        })
        .unwrap_or_default()
}

fn set_wallpaper(uri: &str) -> Result<()> {
    let path = if let Some(path) = uri.strip_prefix("file://") {
        percent_decode(path)
    } else {
        uri.to_owned()
    };
    ensure!(
        Path::new(&path).is_file(),
        "Wallpaper-Datei wurde nicht gefunden."
    );
    run("plasma-apply-wallpaperimage", &[path.as_str()]).context("Wallpaper anwenden")?;
    Ok(())
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && index + 2 < bytes.len()
            && let Ok(byte) = u8::from_str_radix(&value[index + 1..index + 3], 16)
        {
            out.push(byte);
            index += 3;
            continue;
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn apply_live(key: &str, _encoded: &str) {
    let notify = |kind: &str| {
        let _ = qdbus(&[
            "org.kde.KGlobalSettings",
            "/KGlobalSettings",
            "org.kde.KGlobalSettings.notifyChange",
            kind,
            "0",
        ]);
    };
    match key {
        "themes.colorScheme" => {
            if let Some(name) = read_value("kdeglobals", "General", "ColorScheme") {
                let _ = run("plasma-apply-colorscheme", &[name.as_str()]);
            }
        }
        "themes.global" => {
            if let Some(name) = read_value("kdeglobals", "KDE", "LookAndFeelPackage") {
                let _ = run("plasma-apply-lookandfeel", &["--apply", name.as_str()]);
            }
        }
        "themes.plasmaStyle" => {
            if let Some(name) = read_value("plasmarc", "Theme", "name") {
                let _ = run("plasma-apply-desktoptheme", &[name.as_str()]);
            }
        }
        "themes.icon" => {
            let _ = run("kbuildsycoca6", &["--noincremental"]);
            notify("4");
        }
        "themes.cursor" | "themes.cursorSize" => notify("5"),
        "themes.windowDecoration" => {
            let _ = qdbus(&["org.kde.KWin", "/KWin", "org.kde.KWin.reconfigure"]);
        }
        key if key.starts_with("fonts.") => notify("1"),
        key if key.starts_with("effects.") || key.starts_with("windows.") => {
            let _ = qdbus(&["org.kde.KWin", "/KWin", "org.kde.KWin.reconfigure"]);
        }
        _ => {}
    }
}

fn decode_font(raw: &str, default: &str) -> String {
    let raw = if raw.is_empty() { default } else { raw };
    let mut parts = raw.split(',');
    let family = parts.next().unwrap_or("Noto Sans").trim();
    let size = parts
        .next()
        .and_then(|size| size.trim().parse::<f64>().ok())
        .unwrap_or(10.0);
    let size = if size.fract() == 0.0 {
        format!("{}", size as i64)
    } else {
        format!("{size:.1}")
    };
    format!("{family} {size}")
}

fn encode_font(file: &str, group: &str, key: &str, value: &str) -> String {
    let existing = read_value(file, group, key).unwrap_or_else(|| FONT_DEFAULT.into());
    let mut parts: Vec<String> = existing.split(',').map(str::to_owned).collect();
    while parts.len() < 15 {
        parts.push("0".into());
    }
    let (family, size) = split_font(value);
    parts[0] = family;
    parts[1] = size;
    parts.join(",")
}

fn split_font(value: &str) -> (String, String) {
    match value.rsplit_once(' ') {
        Some((family, size)) if size.parse::<f64>().is_ok() => (family.trim().into(), size.into()),
        _ => (value.trim().into(), "10".into()),
    }
}

fn text(value: &Value) -> Result<&str> {
    value
        .as_str()
        .filter(|s| !s.contains('\0'))
        .context("Textwert erwartet.")
}

fn integer(value: &Value) -> Result<i64> {
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number.round() as i64))
        .context("Zahl erwartet.")
}

fn restore_with(
    full: &Value,
    legacy: &Value,
    mut set: impl FnMut(&str, &Value) -> Result<()>,
) -> Vec<String> {
    let mut warnings = Vec::new();
    let mut apply = |key: &str, value: &Value| {
        if let Err(err) = set(key, value) {
            warnings.push(format!("{key}: {err:#}"));
        }
    };
    if let (Some(section), Some(fields)) = (full.as_object(), legacy.as_object()) {
        for (section_name, values) in section {
            for (name, value) in values.as_object().into_iter().flatten() {
                if value.is_null() || full[section_name][name].is_null() {
                    continue;
                }
                let key = format!("{section_name}.{name}");
                if key.starts_with("panel.")
                    && !matches!(
                        key.as_str(),
                        "panel.position" | "panel.height" | "panel.autohide" | "panel.alignment"
                    )
                {
                    continue;
                }
                apply(&key, value);
            }
        }
        for (section_name, values) in fields {
            for (name, value) in values.as_object().into_iter().flatten() {
                let key = format!("{section_name}.{name}");
                if full[section_name][name].is_null() && !value.is_null() {
                    apply(&key, value);
                }
            }
        }
    }
    warnings
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nested_kconfig_groups() {
        let content = "[Containments][23]\nplugin=org.kde.panel\n\n[General]\nfont=Noto Sans,10,-1,0,400,0,0,0,0,0,0,0,0,0,0,1\n";
        let groups = parse_ini(content);
        assert_eq!(groups["Containments][23"]["plugin"], "org.kde.panel");
        assert_eq!(groups["General"]["font"], FONT_DEFAULT);
    }

    #[test]
    fn fonts_round_trip_through_ui_format() {
        let decoded = decode_font(FONT_DEFAULT, FONT_DEFAULT);
        assert_eq!(decoded, "Noto Sans 10");
        assert_eq!(
            split_font("Noto Sans 12"),
            ("Noto Sans".into(), "12".into())
        );
        assert_eq!(split_font("Hack"), ("Hack".into(), "10".into()));
    }

    #[test]
    fn wallpaper_uses_the_desktop_containment_not_the_panel() {
        let content = "[Containments][4]\nformfactor=2\n\n[Containments][4][Wallpaper][org.kde.image][General]\nImage=/tmp/panel.png\n\n[Containments][43]\nformfactor=0\n\n[Containments][43][Wallpaper][org.kde.image][General]\nImage=file:///tmp/desktop.png\n";
        assert_eq!(wallpaper_from_content(content), "file:///tmp/desktop.png");
    }

    #[test]
    fn button_layout_uses_kde_letters() {
        assert_eq!(button_layout().split(':').count(), 2);
    }
}
