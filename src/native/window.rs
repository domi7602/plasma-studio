use std::{cell::RefCell, path::PathBuf, rc::Rc};

use anyhow::{Context, Result, ensure};
use glib::{Bytes, MainContext, Propagation};
use gtk::{gdk, prelude::*};
use serde_json::{Value, json};
use webkit6::{
    NetworkSession, URISchemeRequest, UserContentManager, WebContext, WebView, prelude::*,
};

use crate::{
    app::{Backend, Request},
    storage::Paths,
    wallpapers::{self, IMAGE_EXTENSIONS, ImageRequest, Images},
    worker::Worker,
};

const APP_URL: &str = "studio-app://local/src/renderer/index.html";
type LastPress = Rc<RefCell<Option<gdk::Event>>>;

pub fn run() -> glib::ExitCode {
    glib::set_prgname(Some("plasma-studio"));
    glib::set_application_name("Plasma Studio");

    let inspect = std::env::args_os().any(|arg| arg == "--dev");
    let app = gtk::Application::builder()
        .application_id("org.plasmastudio.App")
        .build();
    app.connect_activate(move |app| {
        if let Some(window) = app.active_window() {
            window.present();
        } else if let Err(error) = open_window(app, inspect) {
            eprintln!("Plasma Studio: {error:#}");
            app.quit();
        }
    });
    app.run_with_args(&["plasma-studio"])
}

fn open_window(app: &gtk::Application, inspect: bool) -> Result<()> {
    let paths = Paths::new();
    let images = Images::default();
    let backend = Backend::spawn(paths.clone(), images.clone())?;

    let window = gtk::ApplicationWindow::builder()
        .application(app)
        .title("Plasma Studio")
        .decorated(false)
        .default_width(1320)
        .default_height(860)
        .build();
    window.set_size_request(1020, 680);

    let last_press = Rc::new(RefCell::new(None));
    capture_pointer(&window, last_press.clone());

    let context = WebContext::new();
    register_protocols(&context, images, paths)?;
    let content = UserContentManager::new();
    register_bridge(&window, &content, backend, last_press)?;
    let settings = webkit6::Settings::builder()
        .enable_developer_extras(inspect)
        .enable_write_console_messages_to_stdout(true)
        .build();
    let view = WebView::builder()
        .web_context(&context)
        .user_content_manager(&content)
        .network_session(&NetworkSession::new_ephemeral())
        .settings(&settings)
        .build();
    view.set_background_color(&gdk::RGBA::new(0.055, 0.063, 0.090, 1.0));
    view.connect_decide_policy(|_, decision, kind| {
        if kind == webkit6::PolicyDecisionType::Response {
            return false;
        }
        let allowed = kind == webkit6::PolicyDecisionType::NavigationAction
            && decision
                .downcast_ref::<webkit6::NavigationPolicyDecision>()
                .and_then(|policy| policy.navigation_action())
                .and_then(|action| action.request())
                .and_then(|request| request.uri())
                .is_some_and(|uri| uri == APP_URL);
        if !allowed {
            decision.ignore();
        }
        !allowed
    });
    view.connect_load_failed(|_, _, uri, error| {
        eprintln!("Plasma Studio: {uri} konnte nicht geladen werden: {error}");
        false
    });

    window.set_child(Some(&view));
    view.load_uri(APP_URL);
    window.present();
    Ok(())
}

fn register_protocols(context: &WebContext, images: Images, paths: Paths) -> Result<()> {
    let gallery_paths = paths.clone();
    let gallery = Worker::new("wallpaper-thumbnails", move || gallery_paths)?;
    let desktop = Worker::new("desktop-preview", move || paths)?;

    if let Some(security) = context.security_manager() {
        security.register_uri_scheme_as_secure("studio-app");
        security.register_uri_scheme_as_display_isolated("studio-app");
        security.register_uri_scheme_as_secure("studio-img");
    }

    context.register_uri_scheme("studio-app", |request| {
        let uri = request.uri().unwrap_or_default();
        let asset: Option<(&[u8], &str)> = match uri.as_str() {
            APP_URL => Some((
                include_bytes!("../renderer/index.html"),
                "text/html; charset=utf-8",
            )),
            "studio-app://local/src/renderer/styles.css" => Some((
                include_bytes!("../renderer/styles.css"),
                "text/css; charset=utf-8",
            )),
            "studio-app://local/src/renderer/bridge.js" => Some((
                include_bytes!("../renderer/bridge.js"),
                "text/javascript; charset=utf-8",
            )),
            "studio-app://local/src/renderer/app.js" => Some((
                include_bytes!("../renderer/app.js"),
                "text/javascript; charset=utf-8",
            )),
            "studio-app://local/src/shared/paths.js" => Some((
                include_bytes!("../shared/paths.js"),
                "text/javascript; charset=utf-8",
            )),
            "studio-app://local/assets/icon.svg" => {
                Some((include_bytes!("../../assets/icon.svg"), "image/svg+xml"))
            }
            _ => None,
        };
        if let Some((bytes, mime)) = asset {
            finish(request, Bytes::from_static(bytes), mime);
        } else {
            missing(request);
        }
    });

    context.register_uri_scheme("studio-img", move |request| {
        let Some(image) = request.uri().and_then(|uri| images.request(&uri)) else {
            missing(request);
            return;
        };
        let worker = if matches!(image, ImageRequest::Thumbnail(_)) {
            gallery.clone()
        } else {
            desktop.clone()
        };
        let request = request.clone();
        MainContext::default().spawn_local(async move {
            match worker
                .run(move |paths| wallpapers::read_image(paths, image))
                .await
            {
                Ok((bytes, mime)) => finish(&request, Bytes::from_owned(bytes), mime),
                Err(_) => missing(&request),
            }
        });
    });
    Ok(())
}

fn finish(request: &URISchemeRequest, bytes: Bytes, mime: &str) {
    let size = bytes.len() as i64;
    request.finish(
        &gio::MemoryInputStream::from_bytes(&bytes),
        size,
        Some(mime),
    );
}

fn missing(request: &URISchemeRequest) {
    request.finish_error(&mut glib::Error::new(
        gio::IOErrorEnum::NotFound,
        "Datei nicht verfügbar.",
    ));
}

fn register_bridge(
    window: &gtk::ApplicationWindow,
    manager: &UserContentManager,
    backend: Worker<Backend>,
    last_press: LastPress,
) -> Result<()> {
    let window = window.downgrade();
    manager.connect_script_message_with_reply_received(
        Some("plasmaStudio"),
        move |_, message, reply| {
            let command = serde_json::from_str::<Request>(&message.to_str());
            let (Ok(command), Some(context), Some(window)) =
                (command, message.context(), window.upgrade())
            else {
                reply.return_error_message("Ungültige Anfrage.");
                return true;
            };
            let backend = backend.clone();
            let last_press = last_press.clone();
            let reply = reply.clone();
            MainContext::default().spawn_local(async move {
                match dispatch(&window, &backend, &last_press, command).await {
                    Ok(value) => reply.return_value(&webkit6::javascriptcore::Value::new_string(
                        &context,
                        Some(&value.to_string()),
                    )),
                    Err(error) => {
                        reply.return_error_message(&format!("{error:#}").replace('\0', "�"))
                    }
                }
            });
            true
        },
    );
    ensure!(
        manager.register_script_message_handler_with_reply("plasmaStudio", None),
        "Die Oberfläche konnte nicht mit der App verbunden werden."
    );
    Ok(())
}

async fn dispatch(
    window: &gtk::ApplicationWindow,
    backend: &Worker<Backend>,
    last_press: &LastPress,
    request: Request,
) -> Result<Value> {
    match request {
        Request::Minimize => {
            window.minimize();
            Ok(Value::Null)
        }
        Request::ToggleMaximize => {
            let maximize = !window.is_maximized();
            if maximize {
                window.maximize();
            } else {
                window.unmaximize();
            }
            Ok(json!(maximize))
        }
        Request::DragWindow => {
            if let Some(event) = last_press.borrow_mut().take()
                && let Some((surface, device, x, y)) = pointer(window, &event)
            {
                surface.begin_move(&device, 1, x, y, event.time());
            }
            Ok(Value::Null)
        }
        Request::Close => {
            window.close();
            Ok(Value::Null)
        }
        Request::CopyText { text } => {
            gtk::prelude::WidgetExt::display(window)
                .clipboard()
                .set_text(&text.replace('\0', "�"));
            Ok(Value::Null)
        }
        Request::PickWallpaperFolder => {
            let chooser = gtk::FileDialog::builder()
                .title("Wallpaper-Ordner hinzufügen")
                .build();
            let path = selected_file(chooser.select_folder_future(Some(window)).await)?;
            match path {
                Some(path) => {
                    backend
                        .run(move |backend| backend.add_wallpaper_folder(&path))
                        .await
                }
                None => Ok(Value::Null),
            }
        }
        Request::PickWallpaperImage => {
            let chooser = dialog("Eigenes Wallpaper wählen", "Bilder", &IMAGE_EXTENSIONS);
            let path = selected_file(chooser.open_future(Some(window)).await)?;
            match path {
                Some(path) => {
                    backend
                        .run(move |backend| backend.choose_wallpaper(&path))
                        .await
                }
                None => Ok(Value::Null),
            }
        }
        Request::ImportPreset => {
            let chooser = dialog("Preset importieren", "Plasma Studio Preset", &["json"]);
            let path = selected_file(chooser.open_future(Some(window)).await)?;
            match path {
                Some(path) => {
                    backend
                        .run(move |backend| backend.import_preset(&path))
                        .await
                }
                None => Ok(Value::Null),
            }
        }
        Request::ExportPreset { id, suggested_name } => {
            let chooser = dialog("Preset exportieren", "Plasma Studio Preset", &["json"]);
            let name = suggested_name
                .as_deref()
                .filter(|name| !name.is_empty())
                .unwrap_or(&id)
                .replace(['/', '\\', '\0'], "-");
            chooser.set_initial_name(Some(&format!("{name}.json")));
            let path = selected_file(chooser.save_future(Some(window)).await)?;
            match path {
                Some(path) => {
                    backend
                        .run(move |backend| backend.export_preset(&id, &path))
                        .await
                }
                None => Ok(json!(false)),
            }
        }
        request => backend.run(move |backend| backend.handle(request)).await,
    }
}

fn dialog(title: &str, name: &str, file_extensions: &[&str]) -> gtk::FileDialog {
    let dialog = gtk::FileDialog::builder().title(title).build();
    let filter = gtk::FileFilter::new();
    filter.set_name(Some(name));
    for extension in file_extensions {
        filter.add_suffix(extension);
    }
    let filters = gio::ListStore::new::<gtk::FileFilter>();
    filters.append(&filter);
    dialog.set_filters(Some(&filters));
    dialog
}

fn selected_file(result: Result<gio::File, glib::Error>) -> Result<Option<PathBuf>> {
    match result {
        Ok(file) => Ok(Some(
            file.path().context("Bitte eine lokale Datei wählen.")?,
        )),
        Err(error)
            if error.matches(gtk::DialogError::Dismissed)
                || error.matches(gtk::DialogError::Cancelled) =>
        {
            Ok(None)
        }
        Err(error) => Err(error.into()),
    }
}

fn pointer(
    window: &gtk::ApplicationWindow,
    event: &gdk::Event,
) -> Option<(gdk::Toplevel, gdk::Device, f64, f64)> {
    let (x, y) = event.position()?;
    Some((window.surface()?.downcast().ok()?, event.device()?, x, y))
}

fn capture_pointer(window: &gtk::ApplicationWindow, last_press: LastPress) {
    let controller = gtk::EventControllerLegacy::new();
    controller.set_propagation_phase(gtk::PropagationPhase::Capture);
    let window_ref = window.downgrade();
    controller.connect_event(move |_, event| {
        if event.event_type() == gdk::EventType::ButtonRelease {
            last_press.borrow_mut().take();
        }
        if event.event_type() != gdk::EventType::ButtonPress
            || !event
                .downcast_ref::<gdk::ButtonEvent>()
                .is_some_and(|event| event.button() == 1)
        {
            return Propagation::Proceed;
        }
        let Some(window) = window_ref.upgrade() else {
            return Propagation::Proceed;
        };
        if !window.is_maximized()
            && let Some((surface, device, x, y)) = pointer(&window, event)
            && let Some(edge) =
                resize_edge(x, y, f64::from(window.width()), f64::from(window.height()))
        {
            surface.begin_resize(edge, Some(&device), 1, x, y, event.time());
            return Propagation::Stop;
        }
        *last_press.borrow_mut() = Some(event.clone());
        Propagation::Proceed
    });
    window.add_controller(controller);
}

fn resize_edge(x: f64, y: f64, width: f64, height: f64) -> Option<gdk::SurfaceEdge> {
    use gdk::SurfaceEdge::*;
    const BORDER: f64 = 5.0;
    let horizontal = if x < BORDER {
        -1
    } else if x >= width - BORDER {
        1
    } else {
        0
    };
    let vertical = if y < BORDER {
        -1
    } else if y >= height - BORDER {
        1
    } else {
        0
    };
    match (horizontal, vertical) {
        (-1, -1) => Some(NorthWest),
        (0, -1) => Some(North),
        (1, -1) => Some(NorthEast),
        (-1, 0) => Some(West),
        (1, 0) => Some(East),
        (-1, 1) => Some(SouthWest),
        (0, 1) => Some(South),
        (1, 1) => Some(SouthEast),
        _ => None,
    }
}
