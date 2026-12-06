# Maintainer: Dominik <domi7602@users.noreply.github.com>
# Hinweis: Das Repository heißt noch cinnamon-studio, das Produkt ist Plasma Studio.
pkgname=plasma-studio-git
pkgver=1.0.0
pkgrel=1
pkgdesc="Kustomisierungsstudio für KDE Plasma 6 (GTK 4 + WebKitGTK)"
arch=('x86_64')
url="https://github.com/domi7602/cinnamon-studio"
license=('MIT')
depends=('gtk4' 'webkitgtk-6.0' 'plasma-workspace' 'kconfig' 'kservice' 'qt6-tools' 'fontconfig')
makedepends=('git' 'rust' 'pkgconf')
provides=('plasma-studio')
conflicts=('plasma-studio')
source=("$pkgname::git+$url.git")
sha256sums=('SKIP')

pkgver() {
  cd "$pkgname"
  printf 'r%s.%s' "$(git rev-list --count HEAD)" "$(git rev-parse --short HEAD)"
}

build() {
  cd "$pkgname"
  export CARGO_TARGET_DIR="$srcdir/target"
  cargo build --locked --release
}

package() {
  cd "$pkgname"
  install -Dm755 "$srcdir/target/release/plasma-studio" "$pkgdir/usr/bin/plasma-studio"
  install -Dm644 plasma-studio.desktop "$pkgdir/usr/share/applications/plasma-studio.desktop"
  install -Dm644 assets/icon.svg "$pkgdir/usr/share/icons/hicolor/scalable/apps/plasma-studio.svg"
}