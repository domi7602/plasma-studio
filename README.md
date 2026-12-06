# Plasma Studio

Eine Rust-Anwendung für **KDE Plasma 6** mit interaktiver Live-Desktop-Vorschau, eigenem Farbplan-Studio, Wallpaper-Galerie und 1-Klick-Snapshots. Das Fenster nutzt GTK 4, die HTML/CSS/JavaScript-Oberfläche läuft im systemeigenen WebKitGTK.

## Funktionen

- **Interaktive Live-Desktop-Vorschau:** Zeigt dein aktuelles Wallpaper, Panel-Position & -Höhe, aktive Fenster, Startmenü-Popup und Fensterknöpfe live an.
- **Farbplan-Studio:** Erzeugt aus einer Akzentfarbe einen vollständigen Plasma-Farbplan (`.colors`) auf Basis von Breeze Dark oder Breeze Light unter `~/.local/share/color-schemes/<Name>.colors` – inklusive Vorlagen, gespeicherter Entwürfe und direkter Live-Anwendung über `plasma-apply-colorscheme`.
- **Erscheinungsbild:** Durchsuchbare Übersicht aller installierten Global Themes, Plasma-Stile, Farbpläne, Fensterdekorationen, Icon- und Cursor-Themes sowie UI-, Titelleisten- und Desktop-Schriften.
- **Panel & Fenster:** Panel-Position (`unten`/`oben`/`links`/`rechts`), Höhe, Auto-Hide/Dock, Ausrichtung, Fensterknopf-Belegung (links/rechts), Fokus-Modus und Anzahl der Arbeitsflächen.
- **Effekte:** KWin-Compositing, Blur, Wobbly Windows, Magic Lamp, Dim Inactive, Sliding Popups und Alt-Tab-Optik.
- **Wallpaper-Galerie:** Durchsucht `/usr/share/wallpapers`, `/usr/share/backgrounds`, `~/Pictures` und eigene Ordner mit Filter, Suchfeld, gecachten Vorschaubildern und 1-Klick-Übernahme.
- **Profile, Snapshots & Auto-Backup:** Sichert beim ersten Start automatisch deinen Ursprungszustand (`~/.config/plasma-studio/initial-backup.json`) und bietet 1-Klick-Stile, eigene Snapshots sowie JSON-Import/Export.

## Für wen ist Plasma Studio gedacht?

Für Nutzer von KDE Plasma 6 auf Arch-basierten Systemen (z. B. CachyOS, Arch Linux, EndeavourOS), die ihren Desktop anpassen möchten, ohne jede Einstellung einzeln in den Systemeinstellungen zu suchen. Die App liest und schreibt echte KDE-Konfigurationsdateien (`kdeglobals`, `kwinrc`, `kcminputrc`, `plasmarc`) und steuert das Panel über Plasma-Scripting.

## Starten

`./run.sh` startet die Rust-Version. Der Desktop-Starter verwendet denselben Einstiegspunkt. Vorhandene Farbpläne, Wallpaper-Ordner, Snapshots und das Ursprungs-Backup werden weiterverwendet.

Für den ersten Build werden Rust ≥ 1.92 und die GTK-/WebKitGTK-Entwicklungspakete benötigt:

```bash
git clone https://github.com/domi7602/cinnamon-studio.git
cd cinnamon-studio
sudo pacman -S --needed base-devel pkg-config rust gtk4 webkitgtk-6.0
./run.sh
```

Nach Änderungen am Code: `./run.sh --build`. Tests: `cargo test --locked`. Die Electron-Version lässt sich mit `npm ci && npm run start:electron` starten.

## Projektstruktur und Wartung

| Pfad | Aufgabe |
| --- | --- |
| [src/native/](src/native/) | Rust-Anwendung und KDE-Integration |
| [src/renderer/](src/renderer/) | HTML-, CSS- und JavaScript-Oberfläche |
| [src/main/](src/main/) und [src/preload/](src/preload/) | Electron-Implementierung |
| [src/shared/](src/shared/) | Gemeinsame Komponenten |
| [tests/](tests/) | JavaScript-Tests |

Für die Electron-Variante zuerst `npm ci` ausführen; `npm test` startet die JavaScript-Tests. Der native Start benötigt GTK 4.10 oder neuer und WebKitGTK 6.0.

## Wiederherstellung und Fehlerbehebung

- Vor umfangreichen Theme- oder Panel-Änderungen einen Snapshot erstellen und das initiale Backup aufbewahren.
- Wenn Änderungen am Quellcode nicht sichtbar sind, mit `./run.sh --build` neu bauen.
- Bei Build-Fehlern Rust-Version, GTK-Version und WebKitGTK-Entwicklungspakete prüfen.
- Manche Änderungen (z. B. Cursor-Themes) werden erst nach einem neuen Login in allen Anwendungen sichtbar.
- Die Vorschau ist kein Ersatz für einen Test auf dem tatsächlichen Plasma-Desktop.

## Lizenz

Die Projektmetadaten in [Cargo.toml](Cargo.toml) und [package.json](package.json) nennen MIT; eine separate Lizenzdatei ist derzeit nicht vorhanden.
