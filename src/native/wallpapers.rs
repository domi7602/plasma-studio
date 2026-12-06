use std::{
    collections::{HashMap, HashSet},
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};

use anyhow::{Context, Result, ensure};
use gdk_pixbuf::Pixbuf;
use serde::Serialize;
use serde_json::{Value, json};
use sha1::{Digest, Sha1};
use url::Url;

use crate::storage::{Paths, read_json, write_file, write_json};

const THUMB_SIZE: i32 = 480;
const DESKTOP_PREVIEW_SIZE: i32 = 1440;
pub const IMAGE_EXTENSIONS: [&str; 5] = ["jpg", "jpeg", "png", "webp", "bmp"];

#[derive(Clone, Default)]
pub struct Images(Arc<RwLock<ImagePaths>>);

#[derive(Default)]
struct ImagePaths {
    wallpaper: Option<PathBuf>,
    gallery: HashMap<PathBuf, String>,
}

pub enum ImageRequest {
    Wallpaper(PathBuf),
    Thumbnail(PathBuf),
    DesktopPreview(PathBuf),
}

impl Images {
    pub fn set_wallpaper(&self, uri: Option<&str>) {
        let path = uri.and_then(path_from_uri);
        self.0.write().expect("Bilderliste").wallpaper = path;
    }

    fn set_gallery(&self, files: &[Wallpaper]) {
        self.0.write().expect("Bilderliste").gallery = files
            .iter()
            .map(|file| (file.path.clone(), file.cache_key.clone()))
            .collect();
    }

    pub fn request(&self, uri: &str) -> Option<ImageRequest> {
        let url = Url::parse(uri).ok()?;
        if url.scheme() != "studio-img" || url.host_str() != Some("local") || url.path() != "/" {
            return None;
        }
        let parameters: HashMap<_, _> = url.query_pairs().collect();
        let path = PathBuf::from(parameters.get("path")?.as_ref());
        let images = self.0.read().ok()?;
        if let Some(key) = parameters.get("thumb") {
            let allowed = images.gallery.get(&path)?;
            (allowed.as_str() == key).then_some(ImageRequest::Thumbnail(path))
        } else if images.wallpaper.as_ref() != Some(&path) {
            None
        } else if parameters
            .get("preview")
            .is_some_and(|kind| kind == "desktop")
        {
            Some(ImageRequest::DesktopPreview(path))
        } else {
            Some(ImageRequest::Wallpaper(path))
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Wallpaper {
    name: String,
    filename: String,
    path: PathBuf,
    uri: String,
    group: String,
    size: u64,
    preview_url: String,
    #[serde(skip)]
    cache_key: String,
}

fn local_uri(path: &Path) -> Result<String> {
    Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| anyhow::anyhow!("Ungültiger lokaler Bildpfad."))
}

fn path_from_uri(uri: &str) -> Option<PathBuf> {
    if uri.starts_with('/') {
        Some(PathBuf::from(uri))
    } else {
        Url::parse(uri).ok()?.to_file_path().ok()
    }
}

fn mime_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn config(paths: &Paths) -> Result<Value> {
    let path = paths.config.join("config.json");
    if !path.try_exists()? {
        return Ok(json!({ "customWallpaperDirs": [] }));
    }
    read_json(&path)
}

fn custom_dirs(config: &Value) -> Vec<PathBuf> {
    config["customWallpaperDirs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .collect()
}

pub fn change_folder(paths: &Paths, dir: &Path, add: bool) -> Result<()> {
    let mut config = config(paths)?;
    ensure!(config.is_object(), "Ungültige Wallpaper-Konfiguration.");
    let mut dirs = custom_dirs(&config);
    if add {
        ensure!(dir.is_absolute() && dir.is_dir(), "Ordner existiert nicht.");
        if !dirs.iter().any(|entry| entry == dir) {
            dirs.push(dir.to_owned());
        }
    } else {
        dirs.retain(|entry| entry != dir);
    }
    config["customWallpaperDirs"] = json!(dirs);
    write_json(&paths.config.join("config.json"), &config)
}

pub fn list(paths: &Paths, images: &Images) -> Result<Value> {
    let external = custom_dirs(&config(paths)?);
    let mut items = Vec::new();
    scan(Path::new("/usr/share/wallpapers"), "KDE", 0, &mut items);
    scan(Path::new("/usr/share/backgrounds"), "System", 0, &mut items);
    scan(&paths.home.join("Pictures"), "Bilder", 0, &mut items);
    for path in &external {
        let label = path
            .file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy();
        scan(path, &label, 0, &mut items);
    }
    let mut seen = HashSet::new();
    items.retain(|file| seen.insert(file.path.clone()));
    images.set_gallery(&items);
    Ok(json!({ "items": items, "customDirs": external }))
}

fn scan(dir: &Path, group: &str, depth: u8, out: &mut Vec<Wallpaper>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
    entries.sort_by_cached_key(|entry| entry.file_name());
    for entry in entries {
        let filename = entry.file_name();
        let Some(filename) = filename.to_str().filter(|name| !name.starts_with('.')) else {
            continue;
        };
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() && depth < 4 {
            scan(
                &path,
                if depth == 0 { filename } else { group },
                depth + 1,
                out,
            );
        } else if kind.is_file()
            && let Some(item) = wallpaper(path, filename, group)
        {
            out.push(item);
        }
    }
}

fn wallpaper(path: PathBuf, filename: &str, group: &str) -> Option<Wallpaper> {
    if !IMAGE_EXTENSIONS.contains(&path.extension()?.to_str()?.to_ascii_lowercase().as_str()) {
        return None;
    }
    let info = fs::metadata(&path).ok()?;
    if info.len() < 4096 {
        return None;
    }
    let cache_key = preview_key(&path, &info, THUMB_SIZE);
    let mut url = Url::parse("studio-img://local/").expect("Vorschau-URI");
    url.query_pairs_mut()
        .append_pair("path", path.to_str()?)
        .append_pair("thumb", &cache_key);
    let name = path.file_stem()?.to_str()?.replace(['_', '-'], " ");
    Some(Wallpaper {
        name,
        filename: filename.to_owned(),
        uri: local_uri(&path).ok()?,
        path,
        group: group.to_owned(),
        size: info.len(),
        preview_url: url.into(),
        cache_key,
    })
}

fn preview_key(path: &Path, info: &fs::Metadata, size: i32) -> String {
    // Same fingerprint as the previous gallery, so existing previews can be reused.
    let mtime_ms = info.mtime() as f64 * 1000.0 + info.mtime_nsec() as f64 / 1e6;
    let key = format!("{}|{mtime_ms}|{}|{size}|0.82", path.display(), info.len());
    format!("{:x}", Sha1::digest(key.as_bytes()))[..24].to_owned()
}

pub fn read_image(paths: &Paths, req: ImageRequest) -> Result<(Vec<u8>, &'static str)> {
    match req {
        ImageRequest::Wallpaper(path) => read_original(&path),
        ImageRequest::Thumbnail(path) => read_preview(paths, &path, THUMB_SIZE),
        ImageRequest::DesktopPreview(path) => {
            if mime_type(&path) == Some("image/svg+xml") {
                read_original(&path)
            } else {
                read_preview(paths, &path, DESKTOP_PREVIEW_SIZE)
            }
        }
    }
}

fn read_original(path: &Path) -> Result<(Vec<u8>, &'static str)> {
    let content_type = mime_type(path).context("Ungültiges Bildformat.")?;
    ensure!(path.is_file(), "Wallpaper wurde nicht gefunden.");
    Ok((fs::read(path)?, content_type))
}

fn read_preview(paths: &Paths, path: &Path, size: i32) -> Result<(Vec<u8>, &'static str)> {
    let info = fs::metadata(path)?;
    ensure!(info.is_file(), "Wallpaper wurde nicht gefunden.");
    let key = preview_key(path, &info, size);
    let jpg = paths.thumb_cache.join(format!("{key}.jpg"));
    let png = paths.thumb_cache.join(format!("{key}.png"));
    let desktop = size == DESKTOP_PREVIEW_SIZE;

    if let Ok(bytes) = fs::read(&jpg)
        && bytes.starts_with(&[0xff, 0xd8, 0xff])
    {
        return Ok((bytes, "image/jpeg"));
    }
    if desktop
        && let Ok(bytes) = fs::read(&png)
        && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
    {
        return Ok((bytes, "image/png"));
    }
    let (_, width, height) =
        Pixbuf::file_info(path).context("Keine Vorschau für dieses Bild verfügbar.")?;
    if desktop && width.max(height) <= size {
        return read_original(path);
    }
    let pixbuf = Pixbuf::from_file_at_scale(path, width.min(size), height.min(size), true)?;
    let oriented = pixbuf.apply_embedded_orientation().unwrap_or(pixbuf);
    let (bytes, mime, target) = if desktop && oriented.has_alpha() {
        (oriented.save_to_bufferv("png", &[])?, "image/png", png)
    } else {
        (
            oriented.save_to_bufferv("jpeg", &[("quality", "82")])?,
            "image/jpeg",
            jpg,
        )
    };
    // The preview is still useful if its cache is read-only.
    let _ = write_file(&target, &bytes);
    Ok((bytes, mime))
}

pub fn uri_for_wallpaper(path: &Path) -> Result<String> {
    ensure!(
        path.is_file() && mime_type(path).is_some(),
        "Ungültige Bilddatei."
    );
    local_uri(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_round_trip_for_older_wallpapers() {
        let path = Path::new("/home/test/Pictures/Urlaub München/#Strand? '25%.jpg");
        let uri = local_uri(path).unwrap();
        assert_eq!(path_from_uri(&uri).as_deref(), Some(path));
        assert_eq!(
            path_from_uri("file://localhost/usr/share/backgrounds/example.jpg").unwrap(),
            Path::new("/usr/share/backgrounds/example.jpg")
        );
    }

    #[test]
    fn preview_keys_change_with_the_source() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let path = file.path();
        let key = preview_key(path, &fs::metadata(path).unwrap(), THUMB_SIZE);
        assert_eq!(
            key,
            preview_key(path, &fs::metadata(path).unwrap(), THUMB_SIZE)
        );
        fs::write(path, b"new data").unwrap();
        assert_ne!(
            key,
            preview_key(path, &fs::metadata(path).unwrap(), THUMB_SIZE)
        );
    }
}
