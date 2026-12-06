(() => {
  const api = window.plasmaStudio;

  const ACCENT_SWATCHES = [
    '#3daee9', '#88c0d0', '#35c470', '#e82127', '#ff7139',
    '#8c5dd9', '#ec4899', '#e5c07b', '#14b8a6',
  ];

  const appState = {
    desktop: null,
    catalogs: null,
    sysInfo: null,
    studioTemplates: [],
    savedStudioThemes: [],
    studioConfig: null,
    presets: { initialBackup: null, userPresets: [], builtinPresets: [] },
    wallpapers: { items: [], customDirs: [], loaded: false },
    activeSection: 'overview',
    activeThemeTab: 'global',
    themeSearch: '',
    wpSearch: '',
    wpGroup: 'Alle',
    overviewMenuOpen: true,
    studioPreviewMenu: true,
    studioPreviewNotif: true,
  };

  // --- Helpers ---
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function hexToRgbTuple(hex) {
    const clean = String(hex || '#3daee9').replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return [61, 174, 233];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbaStr(hex, alpha) {
    const [r, g, b] = hexToRgbTuple(hex);
    return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, Number(alpha))).toFixed(2)})`;
  }

  function setAppAccent(hex) {
    if (!hex) return;
    const [r, g, b] = hexToRgbTuple(hex);
    document.documentElement.style.setProperty('--accent', hex);
    document.documentElement.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  }

  function fileUriToPath(uri) {
    return window.CinnamonStudioPaths.fileUriToPath(uri);
  }

  function toStudioImgUrl(filePath) {
    if (!filePath) return '';
    return `studio-img://local/?path=${encodeURIComponent(filePath)}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(message, isError = false) {
    const stack = $('#toast-stack');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2900);
  }

  function showWarnings(warnings) {
    if (!warnings?.length) return;
    console.warn('Plasma Studio: Preset teilweise angewendet', warnings);
    const preview = warnings.slice(0, 2).join(' · ');
    const more = warnings.length > 2 ? ` (+${warnings.length - 2} weitere)` : '';
    toast(`Teilweise angewendet: ${preview}${more}`, true);
  }

  function parsePangoFont(fontStr) {
    const parts = String(fontStr || 'Noto Sans 10').trim().split(/\s+/);
    const last = parts[parts.length - 1];
    const size = /^\d+(\.\d+)?$/.test(last) ? Number(last) : 10;
    const familyAndStyle = /^\d+(\.\d+)?$/.test(last) ? parts.slice(0, -1).join(' ') : parts.join(' ');
    const styleWords = new Set(['Bold', 'Medium', 'Light', 'Italic', 'Regular', 'SemiBold', 'Thin', 'Black']);
    const famParts = familyAndStyle.split(/\s+/);
    const styles = [];
    while (famParts.length > 1 && styleWords.has(famParts[famParts.length - 1])) {
      styles.unshift(famParts.pop());
    }
    return {
      family: famParts.join(' ') || 'Noto Sans',
      style: styles.join(' '),
      size: Math.round(size),
    };
  }

  function formatPangoFont(family, style, size) {
    return [family, style, Math.max(7, Math.min(28, Number(size) || 10))].filter(Boolean).join(' ');
  }

  function debounce(fn, delay = 180) {
    let t = null;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), delay);
    };
  }

  async function applySettingLive(key, value, successMsg) {
    try {
      appState.desktop = await api.setSetting(key, value);
      refreshUI();
      if (successMsg) toast(successMsg);
    } catch (err) {
      toast(`Fehler: ${err.message || err}`, true);
    }
  }

  function schemeMeta(name) {
    return appState.catalogs?.colorSchemes?.find((t) => t.name === name);
  }

  function currentAccent() {
    if (appState.activeSection === 'studio' && appState.studioConfig) {
      return appState.studioConfig.accentColor;
    }
    return schemeMeta(appState.desktop?.themes?.colorScheme)?.accent || '#3daee9';
  }

  // --- Interactive Desktop Preview Renderer ---
  function renderDesktopStage(container, { useStudioDraft = false, showMenu = true, showNotif = false } = {}) {
    if (!container || !appState.desktop) return;
    const st = appState.desktop;
    const panel = st.panel;

    const draft = useStudioDraft ? appState.studioConfig : null;
    const accent = draft?.accentColor || schemeMeta(st.themes.colorScheme)?.accent || '#3daee9';
    const isDark = draft ? draft.baseVariant !== 'light' : (schemeMeta(st.themes.colorScheme)?.isDark ?? true);
    const panelBg = isDark ? '#1b1e20' : '#eff0f1';
    const panelText = isDark ? '#eff0f1' : '#232629';
    const menuBg = isDark ? '#202326' : '#fcfcfc';

    const wpPath = fileUriToPath(st.background.pictureUri);
    const wpUrl = wpPath ? api.desktopPreviewUrl(wpPath) : '';
    container.style.backgroundColor = isDark ? '#12181d' : '#d7dde3';
    container.style.backgroundImage = wpUrl ? `url("${wpUrl}")` : 'none';
    container.style.backgroundSize = 'cover';
    container.style.backgroundRepeat = 'no-repeat';

    const pos = panel.position || 'bottom';
    const isVertical = pos === 'left' || pos === 'right';
    const scaledPanelSize = Math.max(22, Math.min(48, Math.round((panel.height || 44) * 0.7)));

    const panelStyles = [
      `background: ${rgbaStr(panelBg, 0.94)}`,
      `color: ${panelText}`,
      isVertical ? `width: ${scaledPanelSize}px` : `height: ${scaledPanelSize}px`,
      'box-shadow: 0 -2px 12px rgba(0,0,0,0.35)',
    ].join(';');

    const activeBtnStyle = `background:${rgbaStr(accent, 0.25)};border-bottom:2px solid ${accent};border-radius:4px;`;

    const layout = String(st.windows.buttonLayout || ':IAX');
    const [leftLetters, rightLetters] = layout.split(':');
    const buttonHtml = (letters) =>
      Array.from(letters || '')
        .map((ch) => {
          const cls = ch === 'X' ? 'close' : ch === 'I' ? 'min' : ch === 'A' ? 'max' : '';
          return `<i class="${cls}"></i>`;
        })
        .join('');

    const menuPosStyle =
      pos === 'top'
        ? `top:${scaledPanelSize + 8}px;left:10px;`
        : pos === 'right'
        ? `bottom:12px;right:${scaledPanelSize + 8}px;`
        : pos === 'left'
        ? `top:12px;left:${scaledPanelSize + 8}px;`
        : `bottom:${scaledPanelSize + 8}px;left:10px;`;

    const menuHtml = showMenu
      ? `<div class="stage-menu" style="${menuPosStyle}background:${rgbaStr(menuBg, 0.97)};color:${panelText};border-radius:10px;border:1px solid rgba(255,255,255,0.08)">
          <div class="stage-menu-search" style="border:1px solid ${accent}">⌕ Suchen…</div>
          <div class="stage-menu-item active" style="background:${rgbaStr(accent, 0.32)}">✦ Plasma Studio</div>
          <div class="stage-menu-item">▤ Dolphin</div>
          <div class="stage-menu-item">❯_ Konsole</div>
          <div class="stage-menu-item">⚙ Systemeinstellungen</div>
        </div>`
      : '';

    const notifHtml = showNotif
      ? `<div class="stage-notif" style="${pos === 'top' ? `top:${scaledPanelSize + 10}px` : ''};background:${rgbaStr(menuBg, 0.97)};color:${panelText};border-radius:10px;border:1px solid rgba(255,255,255,0.08)">
          <strong>Lautstärke</strong>
          <span style="opacity:0.75">Sony ULT WEAR · 72%</span>
          <div class="stage-notif-bar"><div class="stage-notif-fill" style="background:${accent}"></div></div>
        </div>`
      : '';

    const now = new Date();
    const clockText = now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

    const windowHtml = `
      <div class="stage-window${isDark ? '' : ' light'}">
        <div class="stage-win-header">
          ${leftLetters ? `<div class="stage-win-btns">${buttonHtml(leftLetters)}</div>` : ''}
          <span>Dolphin — Startseite</span>
          <div class="stage-win-btns">${buttonHtml(rightLetters)}</div>
        </div>
        <div class="stage-win-body">
          <div class="stage-win-bar accent" style="background:${accent}"></div>
          <div class="stage-win-bar"></div>
          <div class="stage-win-cards">
            <div class="stage-win-tile"></div>
            <div class="stage-win-tile"></div>
          </div>
        </div>
      </div>`;

    const panelHtml = `
      <div class="stage-panel pos-${pos}" style="${panelStyles}">
        <div class="stage-panel-group">
          <div class="stage-panel-btn" data-stage-menu-toggle="1" style="background:${rgbaStr(accent, 0.22)};color:${panelText}">
            <span style="color:${accent}">◈</span>${isVertical ? '' : ' Anwendungen'}
          </div>
          <div class="stage-panel-btn" style="${activeBtnStyle}">
            <span>✦</span>${isVertical ? '' : ' Plasma Studio'}
          </div>
          <div class="stage-panel-btn" style="opacity:0.75">
            <span>▤</span>${isVertical ? '' : ' Dolphin'}
          </div>
        </div>
        <div class="stage-panel-group">
          <span class="stage-panel-clock">${escapeHtml(clockText)}</span>
        </div>
      </div>`;

    container.innerHTML = `${windowHtml}${menuHtml}${notifHtml}${panelHtml}`;

    const menuToggle = container.querySelector('[data-stage-menu-toggle]');
    if (menuToggle && !useStudioDraft) {
      menuToggle.addEventListener('click', () => {
        appState.overviewMenuOpen = !appState.overviewMenuOpen;
        renderDesktopStage(container, { useStudioDraft: false, showMenu: appState.overviewMenuOpen, showNotif: false });
      });
    }
  }

  // --- Overview Section ---
  function renderOverview() {
    const st = appState.desktop;
    if (!st) return;

    renderDesktopStage($('#overview-stage'), {
      useStudioDraft: false,
      showMenu: appState.overviewMenuOpen,
      showNotif: false,
    });

    const stats = [
      { label: 'Global Theme', value: st.themes.global || 'Standard', jump: 'themes' },
      { label: 'Farbplan & Stil', value: `${st.themes.colorScheme} · ${st.themes.plasmaStyle}`, jump: 'themes' },
      { label: 'Panel', value: `${st.panel.position.toUpperCase()} · ${st.panel.height} px`, jump: 'panel' },
      { label: 'Fenster & Schrift', value: `${st.fonts.interface} · ${st.windows.numWorkspaces} WS`, jump: 'panel' },
    ];

    $('#overview-stats').innerHTML = stats
      .map(
        (item) => `
      <div class="stat-tile" data-jump="${item.jump}">
        <div class="stat-label">${escapeHtml(item.label)}</div>
        <div class="stat-value" title="${escapeHtml(item.value)}">${escapeHtml(item.value)}</div>
      </div>`
      )
      .join('');

    $('#overview-quick-presets').innerHTML = appState.presets.builtinPresets
      .map(
        (p) => `
      <button class="quick-preset-card" data-apply-preset="${escapeHtml(p.id)}">
        <div class="quick-preset-top">
          <span class="color-dot" style="background:${p.accent || '#3daee9'};color:${p.accent || '#3daee9'}"></span>
          <strong>${escapeHtml(p.name)}</strong>
        </div>
        <p class="muted small">${escapeHtml(p.description)}</p>
      </button>`
      )
      .join('');
  }

  // --- Farbplan-Studio ---
  function syncStudioInputsFromConfig() {
    const cfg = appState.studioConfig;
    if (!cfg) return;

    $('#st-themeName').value = cfg.themeName;
    $('#st-baseVariant').value = cfg.baseVariant;
    $('#st-accentColor').value = cfg.accentColor;
    $('#st-accentColor-val').textContent = cfg.accentColor;

    setAppAccent(cfg.accentColor);
    renderDesktopStage($('#studio-stage'), {
      useStudioDraft: true,
      showMenu: appState.studioPreviewMenu,
      showNotif: appState.studioPreviewNotif,
    });
  }

  function renderStudioLists() {
    $('#studio-accent-swatches').innerHTML = ACCENT_SWATCHES.map(
      (hex) => `<button class="swatch" data-swatch="${hex}" style="background:${hex}" title="${hex}"></button>`
    ).join('');

    $('#studio-templates').innerHTML = appState.studioTemplates
      .map(
        (t) => `
      <button class="template-pill" data-template-id="${escapeHtml(t.id)}" title="${escapeHtml(t.description)}">
        <span class="color-dot" style="background:${t.config.accentColor};color:${t.config.accentColor}"></span>
        ${escapeHtml(t.label)}
      </button>`
      )
      .join('');

    const savedWrap = $('#studio-saved-wrap');
    if (appState.savedStudioThemes.length === 0) {
      savedWrap.style.display = 'none';
    } else {
      savedWrap.style.display = 'block';
      $('#studio-saved-list').innerHTML = appState.savedStudioThemes
        .map(
          (t) => `
        <div class="saved-pill-wrap">
          <button data-load-studio="${escapeHtml(t.themeName)}">
            <span class="color-dot" style="display:inline-block;width:8px;height:8px;margin-right:5px;background:${t.accentColor};color:${t.accentColor}"></span>
            ${escapeHtml(t.themeName)}
          </button>
          <button class="del-x" data-del-studio="${escapeHtml(t.themeName)}" title="Farbplan löschen">✕</button>
        </div>`
        )
        .join('');
    }
  }

  // --- Erscheinungsbild ---
  function renderThemesSection() {
    const st = appState.desktop;
    const cat = appState.catalogs;
    if (!st || !cat) return;

    const q = appState.themeSearch.trim().toLowerCase();

    const renderGrid = (items, activeName, settingKey, kind) => {
      const filtered = q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
      if (!filtered.length) {
        return `<p class="muted">Keine Einträge für „${escapeHtml(q)}“ gefunden.</p>`;
      }
      return filtered
        .map((item) => {
          const isActive = item.name === activeName;
          const dotColor = item.accent || (item.isDark ? '#64748b' : '#cbd5e1');
          return `
          <button class="theme-card${isActive ? ' active' : ''}" data-setting-key="${settingKey}" data-setting-val="${escapeHtml(item.name)}">
            <div class="theme-card-top">
              <span class="theme-card-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
              <span class="color-dot" style="background:${dotColor};color:${dotColor}"></span>
            </div>
            <div class="theme-badges">
              ${item.isStudio ? '<span class="mini-tag studio">Studio</span>' : ''}
              ${item.isUser ? '<span class="mini-tag">Benutzer</span>' : '<span class="mini-tag">System</span>'}
              ${kind !== 'icon' && kind !== 'cursor' ? `<span class="mini-tag">${item.isDark ? 'Dunkel' : 'Hell'}</span>` : ''}
            </div>
          </button>`;
        })
        .join('');
    };

    $('#count-global').textContent = cat.globalThemes.length;
    $('#count-plasmaStyle').textContent = cat.plasmaStyles.length;
    $('#count-colorScheme').textContent = cat.colorSchemes.length;
    $('#count-decoration').textContent = cat.windowDecorations.length;
    $('#count-icon').textContent = cat.icons.length;
    $('#count-cursor').textContent = cat.cursors.length;

    $('#grid-global').innerHTML = renderGrid(cat.globalThemes, st.themes.global, 'themes.global', 'global');
    $('#grid-plasmaStyle').innerHTML = renderGrid(cat.plasmaStyles, st.themes.plasmaStyle, 'themes.plasmaStyle', 'plasmaStyle');
    $('#grid-colorScheme').innerHTML = renderGrid(cat.colorSchemes, st.themes.colorScheme, 'themes.colorScheme', 'colorScheme');
    $('#grid-decoration').innerHTML = renderGrid(cat.windowDecorations, st.themes.windowDecoration, 'themes.windowDecoration', 'decoration');
    $('#grid-icon').innerHTML = renderGrid(cat.icons, st.themes.icon, 'themes.icon', 'icon');
    $('#grid-cursor').innerHTML = renderGrid(cat.cursors, st.themes.cursor, 'themes.cursor', 'cursor');

    $('#cursor-size-range').value = st.themes.cursorSize;
    $('#cursor-size-val').textContent = `${st.themes.cursorSize} px`;

    const populateFontSelect = (selectEl, currentFontStr, sizeEl) => {
      const parsed = parsePangoFont(currentFontStr);
      if (selectEl.options.length === 0) {
        const opts = cat.fonts.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join('');
        selectEl.innerHTML = opts;
      }
      if (!cat.fonts.includes(parsed.family)) {
        const opt = document.createElement('option');
        opt.value = parsed.family;
        opt.textContent = parsed.family;
        selectEl.prepend(opt);
      }
      selectEl.value = parsed.family;
      selectEl.dataset.style = parsed.style;
      sizeEl.value = parsed.size;
    };

    populateFontSelect($('#font-interface-family'), st.fonts.interface, $('#font-interface-size'));
    populateFontSelect($('#font-titlebar-family'), st.fonts.titlebar, $('#font-titlebar-size'));
    populateFontSelect($('#font-desktop-family'), st.fonts.desktop, $('#font-desktop-size'));
  }

  // --- Panel & Fenster ---
  function renderPanelSection() {
    const st = appState.desktop;
    if (!st) return;

    $$('#panel-pos-grid .pos-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pos === st.panel.position);
    });

    $('#panel-height-range').value = st.panel.height;
    $('#panel-height-val').textContent = `${st.panel.height} px`;

    $$('#panel-autohide-seg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.value === st.panel.autohide);
    });

    $$('#panel-align-seg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.value === st.panel.alignment);
    });

    $$('#button-layout-cards .layout-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.layout === st.windows.buttonLayout);
    });

    $('#win-focus').value = st.windows.focusMode;
    $('#win-workspaces').value = st.windows.numWorkspaces;
  }

  // --- Effekte ---
  function renderEffectsSection() {
    const st = appState.desktop;
    if (!st) return;

    $('#eff-compositing').checked = Boolean(st.effects.compositing);
    $('#eff-blur').checked = Boolean(st.effects.blur);
    $('#eff-wobbly').checked = Boolean(st.effects.wobbly);
    $('#eff-magiclamp').checked = Boolean(st.effects.magicLamp);
    $('#eff-dim').checked = Boolean(st.effects.dimInactive);
    $('#eff-sliding').checked = Boolean(st.effects.slidingPopups);
    $('#eff-alttab').value = st.windows.altTabStyle;
    $('#iface-singleclick').checked = Boolean(st.interface.singleClick);
  }

  // --- Wallpapers ---
  async function ensureWallpapersLoaded() {
    if (appState.wallpapers.loading) return;
    if (appState.wallpapers.loaded) {
      if (appState.activeSection === 'wallpapers') renderSection('wallpapers');
      return;
    }
    appState.wallpapers.loading = true;
    try {
      const res = await api.listWallpapers();
      appState.wallpapers = { ...res, loaded: true, loading: false };
      if (appState.activeSection === 'wallpapers') renderSection('wallpapers');
    } catch (err) {
      appState.wallpapers.loading = false;
      toast(`Wallpaper konnten nicht geladen werden: ${err.message}`, true);
    }
  }

  function updateWallpaperThumbnails(data) {
    appState.wallpapers = { ...appState.wallpapers, ...data, loaded: true, loading: false };
    if (appState.activeSection !== 'wallpapers') {
      dirtySections.add('wallpapers');
      return;
    }

    const byUri = new Map((data.items || []).map((item) => [item.uri, item]));
    for (const card of $$('#wallpaper-grid .wp-card')) {
      const item = byUri.get(card.dataset.wpUri);
      if (!item?.thumbPath) continue;
      const src = toStudioImgUrl(item.thumbPath);
      const existing = card.querySelector('img.wp-thumb');
      if (existing) {
        if (existing.src !== src) existing.src = src;
        continue;
      }
      const placeholder = card.querySelector('.wp-thumb-pending');
      if (!placeholder) continue;
      const img = document.createElement('img');
      img.className = 'wp-thumb';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = src;
      img.alt = item.name || '';
      placeholder.replaceWith(img);
    }
    dirtySections.delete('wallpapers');
  }

  function renderWallpapersSection() {
    const st = appState.desktop;
    if (!st) return;

    const items = appState.wallpapers.items || [];
    const groups = ['Alle', ...Array.from(new Set(items.map((i) => i.group)))];

    $('#wp-groups').innerHTML = groups
      .map(
        (g) =>
          `<button class="filter-pill${appState.wpGroup === g ? ' active' : ''}" data-wp-group="${escapeHtml(g)}">${escapeHtml(g)}</button>`
      )
      .join('');

    const q = appState.wpSearch.trim().toLowerCase();
    const activePath = fileUriToPath(st.background.pictureUri);

    const filtered = items.filter((item) => {
      if (appState.wpGroup !== 'Alle' && item.group !== appState.wpGroup) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.group.toLowerCase().includes(q)) return false;
      return true;
    });

    if (!filtered.length) {
      $('#wallpaper-grid').innerHTML = `<p class="muted">Keine Wallpaper in dieser Ansicht gefunden.</p>`;
      return;
    }

    $('#wallpaper-grid').innerHTML = filtered
      .map((wp) => {
        const isActive = wp.path === activePath;
        const previewUrl = wp.previewUrl || toStudioImgUrl(wp.thumbPath);
        const preview = previewUrl
          ? `<img class="wp-thumb" loading="lazy" decoding="async" src="${escapeHtml(previewUrl)}" alt="${escapeHtml(wp.name)}" />`
          : '<div class="wp-thumb wp-thumb-pending"><span>Vorschau…</span></div>';
        return `
        <div class="wp-card${isActive ? ' active' : ''}" data-wp-uri="${escapeHtml(wp.uri)}" title="${escapeHtml(wp.path)}">
          ${isActive ? '<span class="wp-active-badge">Aktiv</span>' : ''}
          ${preview}
          <div class="wp-meta">
            <span class="wp-name">${escapeHtml(wp.name)}</span>
            <span class="mini-tag">${escapeHtml(wp.group)}</span>
          </div>
        </div>`;
      })
      .join('');
  }

  // --- Presets & Snapshots ---
  function renderPresetsSection() {
    const { initialBackup, builtinPresets, userPresets } = appState.presets;

    if (initialBackup?.createdAt) {
      const dt = new Date(initialBackup.createdAt).toLocaleString('de-DE');
      const legacyNote = initialBackup.fullState
        ? ''
        : ' · Hinweis: Dieses Backup stammt von einer älteren Version und enthält nicht alle Einstellungen.';
      $('#backup-meta').textContent = `Gesichert am ${dt} · Global Theme: ${initialBackup.state?.themes?.global || '—'}, Farbplan: ${initialBackup.state?.themes?.colorScheme || '—'}${legacyNote}`;
    }

    const renderPresetCard = (p, isUser) => {
      const accent = p.accent || p.studioTheme?.accentColor || '#3daee9';
      const dateStr = p.createdAt ? new Date(p.createdAt).toLocaleString('de-DE') : 'Kuratiertes Profil';
      return `
      <div class="preset-card">
        <div>
          <div class="quick-preset-top">
            <span class="color-dot" style="background:${accent};color:${accent}"></span>
            <strong>${escapeHtml(p.name)}</strong>
          </div>
          <p class="muted small" style="margin-top:4px">${escapeHtml(p.description || 'Komplettes Plasma-Setup')}</p>
          <p class="muted small" style="margin-top:6px;opacity:0.7">${escapeHtml(dateStr)}</p>
        </div>
        <div class="preset-card-actions">
          <button class="btn primary sm" data-apply-preset="${escapeHtml(p.id)}">Anwenden</button>
          <button class="btn secondary sm" data-export-preset="${escapeHtml(p.id)}" data-export-name="${escapeHtml(p.name)}">Exportieren</button>
          ${isUser ? `<button class="btn danger sm" data-delete-preset="${escapeHtml(p.id)}">Löschen</button>` : ''}
        </div>
      </div>`;
    };

    $('#builtin-presets-grid').innerHTML = builtinPresets.map((p) => renderPresetCard(p, false)).join('');
    $('#user-presets-grid').innerHTML = userPresets.length
      ? userPresets.map((p) => renderPresetCard(p, true)).join('')
      : `<div class="glass-card"><p class="muted">Noch keine eigenen Snapshots gespeichert – lege oben deinen ersten an!</p></div>`;
  }

  // --- Header & Sections ---
  function renderHeader() {
    const st = appState.desktop;
    if (!st) return;
    const ver = appState.sysInfo?.desktopVersion || 'KDE Plasma';
    $('#sys-badge').textContent = `${ver} · ${st.themes.global || 'Standard'}`;
    $('#sidebar-active-theme').textContent = st.themes.global || 'Standard';

    if (appState.activeSection !== 'studio') {
      setAppAccent(currentAccent());
    }
  }

  const SECTION_RENDERERS = {
    overview: renderOverview,
    studio: () => {
      renderStudioLists();
      syncStudioInputsFromConfig();
    },
    themes: renderThemesSection,
    panel: renderPanelSection,
    effects: renderEffectsSection,
    wallpapers: renderWallpapersSection,
    presets: renderPresetsSection,
  };
  const dirtySections = new Set(Object.keys(SECTION_RENDERERS));

  function markAllSectionsDirty() {
    for (const id of Object.keys(SECTION_RENDERERS)) dirtySections.add(id);
  }

  function renderSection(sectionId) {
    const renderer = SECTION_RENDERERS[sectionId];
    if (!renderer) return;
    renderer();
    dirtySections.delete(sectionId);
  }

  function refreshUI() {
    markAllSectionsDirty();
    renderHeader();
    if (appState.activeSection === 'wallpapers' && !appState.wallpapers.loaded) {
      ensureWallpapersLoaded();
      return;
    }
    renderSection(appState.activeSection);
  }

  function switchSection(sectionId) {
    appState.activeSection = sectionId;
    $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.section === sectionId));
    $$('.section').forEach((sec) => sec.classList.toggle('active', sec.id === `section-${sectionId}`));
    $('#main-content').scrollTop = 0;
    renderHeader();

    if (sectionId === 'wallpapers' && !appState.wallpapers.loaded) {
      ensureWallpapersLoaded();
      return;
    }
    if (dirtySections.has(sectionId)) renderSection(sectionId);
  }

  // --- Event Listeners ---
  function bindEvents() {
    $('#win-min').addEventListener('click', () => api.minimize());
    $('#win-max').addEventListener('click', () => api.toggleMaximize());
    $('#win-close').addEventListener('click', () => api.close());

    $('#btn-refresh').addEventListener('click', async () => {
      appState.desktop = await api.getState();
      refreshUI();
      toast('Plasma-Zustand aktualisiert.');
    });

    $('#btn-reload-theme').addEventListener('click', async () => {
      try {
        await api.reloadTheme(appState.desktop?.themes?.colorScheme);
        toast('Farbplan live neu angewendet.');
      } catch (err) {
        toast(`Reload fehlgeschlagen: ${err.message}`, true);
      }
    });

    const restoreInitial = async () => {
      try {
        const res = await api.applyPreset('initial-backup');
        appState.desktop = res.state;
        if (res.colorSchemes) appState.catalogs.colorSchemes = res.colorSchemes;
        appState.savedStudioThemes = res.savedStudioThemes;
        refreshUI();
        toast('Ursprungszustand (Auto-Backup) wiederhergestellt!');
        showWarnings(res.warnings);
      } catch (err) {
        toast(`Fehler beim Wiederherstellen: ${err.message}`, true);
      }
    };
    $('#btn-quick-restore').addEventListener('click', restoreInitial);
    $('#btn-restore-initial').addEventListener('click', restoreInitial);

    $('#nav-list').addEventListener('click', (e) => {
      const btn = e.target.closest('.nav-item');
      if (btn) switchSection(btn.dataset.section);
    });

    document.body.addEventListener('click', (e) => {
      const jump = e.target.closest('[data-jump]');
      if (jump) switchSection(jump.dataset.jump);
    });

    $('#btn-toggle-preview-menu').addEventListener('click', () => {
      appState.overviewMenuOpen = !appState.overviewMenuOpen;
      renderOverview();
    });

    $('#studio-preview-menu').addEventListener('change', (e) => {
      appState.studioPreviewMenu = e.target.checked;
      syncStudioInputsFromConfig();
    });
    $('#studio-preview-notif').addEventListener('change', (e) => {
      appState.studioPreviewNotif = e.target.checked;
      syncStudioInputsFromConfig();
    });

    $('#st-themeName').addEventListener('input', (e) => {
      appState.studioConfig.themeName = e.target.value;
    });
    $('#st-baseVariant').addEventListener('change', (e) => {
      appState.studioConfig.baseVariant = e.target.value;
      syncStudioInputsFromConfig();
    });
    $('#st-accentColor').addEventListener('input', (e) => {
      appState.studioConfig.accentColor = e.target.value;
      syncStudioInputsFromConfig();
    });

    $('#studio-accent-swatches').addEventListener('click', (e) => {
      const sw = e.target.closest('[data-swatch]');
      if (!sw) return;
      appState.studioConfig.accentColor = sw.dataset.swatch;
      syncStudioInputsFromConfig();
    });

    $('#studio-templates').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-template-id]');
      if (!btn) return;
      const tpl = appState.studioTemplates.find((t) => t.id === btn.dataset.templateId);
      if (!tpl) return;
      appState.studioConfig = { ...tpl.config };
      syncStudioInputsFromConfig();
      toast(`Vorlage „${tpl.label}“ in den Editor geladen.`);
    });

    $('#studio-saved-list').addEventListener('click', async (e) => {
      const loadBtn = e.target.closest('[data-load-studio]');
      if (loadBtn) {
        const found = appState.savedStudioThemes.find((t) => t.themeName === loadBtn.dataset.loadStudio);
        if (found) {
          appState.studioConfig = { ...found };
          syncStudioInputsFromConfig();
          toast(`Farbplan „${found.themeName}“ geladen.`);
        }
        return;
      }
      const delBtn = e.target.closest('[data-del-studio]');
      if (delBtn) {
        try {
          const res = await api.deleteStudioTheme(delBtn.dataset.delStudio);
          if (res.colorSchemes) appState.catalogs.colorSchemes = res.colorSchemes;
          appState.savedStudioThemes = res.savedStudioThemes;
          refreshUI();
          toast(`Farbplan „${delBtn.dataset.delStudio}“ gelöscht.`);
        } catch (err) {
          toast(err.message, true);
        }
      }
    });

    $('#btn-apply-studio').addEventListener('click', async () => {
      try {
        const res = await api.applyStudioTheme(appState.studioConfig, true);
        appState.desktop = res.state;
        if (res.colorSchemes) appState.catalogs.colorSchemes = res.colorSchemes;
        appState.savedStudioThemes = res.savedStudioThemes;
        appState.studioConfig = { ...res.result.config };
        refreshUI();
        toast(`✦ Farbplan „${res.result.themeName}“ live angewendet!`);
      } catch (err) {
        toast(`Anwenden fehlgeschlagen: ${err.message}`, true);
      }
    });

    $('#btn-open-themes-dir').addEventListener('click', () => api.openThemesFolder());

    $('#btn-view-css').addEventListener('click', async () => {
      const scheme = await api.previewStudioCss(appState.studioConfig);
      $('#css-preview-content').textContent = scheme;
      $('#css-modal').classList.remove('hidden');
    });
    $('#btn-close-css').addEventListener('click', () => $('#css-modal').classList.add('hidden'));
    $('#css-modal').addEventListener('click', (e) => {
      if (e.target.id === 'css-modal') $('#css-modal').classList.add('hidden');
    });
    $('#btn-copy-css').addEventListener('click', async () => {
      const text = $('#css-preview-content').textContent;
      if (api.copyText) await api.copyText(text);
      else await navigator.clipboard.writeText(text);
      toast('Farbplan in die Zwischenablage kopiert.');
    });

    // Erscheinungsbild
    $('#theme-search').addEventListener('input', (e) => {
      appState.themeSearch = e.target.value;
      renderThemesSection();
    });

    $('#btn-rescan-themes').addEventListener('click', async () => {
      const res = await api.rescanThemes();
      const { savedStudioThemes, ...catalog } = res;
      appState.catalogs = { ...appState.catalogs, ...catalog };
      appState.savedStudioThemes = savedStudioThemes;
      refreshUI();
      toast('Erscheinungsbild neu eingelesen.');
    });

    $('#theme-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (!btn) return;
      appState.activeThemeTab = btn.dataset.tab;
      $$('#theme-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      $$('#section-themes .tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
    });

    $('#section-themes').addEventListener('click', (e) => {
      const card = e.target.closest('.theme-card');
      if (!card) return;
      applySettingLive(card.dataset.settingKey, card.dataset.settingVal, `Aktiviert: ${card.dataset.settingVal}`);
    });

    $('#cursor-size-range').addEventListener('change', (e) => {
      applySettingLive('themes.cursorSize', Number(e.target.value), `Cursor-Größe: ${e.target.value} px`);
    });
    $('#cursor-size-range').addEventListener('input', (e) => {
      $('#cursor-size-val').textContent = `${e.target.value} px`;
    });

    const bindFontPair = (famId, sizeId, settingKey, label) => {
      const handler = () => {
        const famEl = $(famId);
        const sizeEl = $(sizeId);
        const val = formatPangoFont(famEl.value, famEl.dataset.style || '', sizeEl.value);
        applySettingLive(settingKey, val, `${label}: ${val}`);
      };
      $(famId).addEventListener('change', handler);
      $(sizeId).addEventListener('change', handler);
    };
    bindFontPair('#font-interface-family', '#font-interface-size', 'fonts.interface', 'Systemschrift');
    bindFontPair('#font-titlebar-family', '#font-titlebar-size', 'fonts.titlebar', 'Titelleiste');
    bindFontPair('#font-desktop-family', '#font-desktop-size', 'fonts.desktop', 'Desktop-Schrift');

    // Panel & Fenster
    $('#panel-pos-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pos]');
      if (btn) applySettingLive('panel.position', btn.dataset.pos, `Panel-Position: ${btn.dataset.pos}`);
    });

    const debouncedHeight = debounce((v) => applySettingLive('panel.height', v, `Panel-Höhe: ${v} px`), 180);
    $('#panel-height-range').addEventListener('input', (e) => {
      $('#panel-height-val').textContent = `${e.target.value} px`;
      debouncedHeight(Number(e.target.value));
    });

    $('#panel-autohide-seg').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-value]');
      if (btn) applySettingLive('panel.autohide', btn.dataset.value, 'Panel-Ausblendmodus aktualisiert.');
    });

    $('#panel-align-seg').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-value]');
      if (btn) applySettingLive('panel.alignment', btn.dataset.value, 'Panel-Ausrichtung aktualisiert.');
    });

    $('#button-layout-cards').addEventListener('click', (e) => {
      const card = e.target.closest('[data-layout]');
      if (card) applySettingLive('windows.buttonLayout', card.dataset.layout, 'Fenster-Buttons aktualisiert.');
    });

    $('#win-focus').addEventListener('change', (e) => applySettingLive('windows.focusMode', e.target.value));
    $('#win-workspaces').addEventListener('change', (e) => applySettingLive('windows.numWorkspaces', Number(e.target.value), `Arbeitsflächen: ${e.target.value}`));

    // Effekte
    $('#eff-compositing').addEventListener('change', (e) => applySettingLive('effects.compositing', e.target.checked));
    $('#eff-blur').addEventListener('change', (e) => applySettingLive('effects.blur', e.target.checked));
    $('#eff-wobbly').addEventListener('change', (e) => applySettingLive('effects.wobbly', e.target.checked));
    $('#eff-magiclamp').addEventListener('change', (e) => applySettingLive('effects.magicLamp', e.target.checked));
    $('#eff-dim').addEventListener('change', (e) => applySettingLive('effects.dimInactive', e.target.checked));
    $('#eff-sliding').addEventListener('change', (e) => applySettingLive('effects.slidingPopups', e.target.checked));
    $('#eff-alttab').addEventListener('change', (e) => applySettingLive('windows.altTabStyle', e.target.value, 'Alt+Tab-Stil aktualisiert.'));
    $('#iface-singleclick').addEventListener('change', (e) => applySettingLive('interface.singleClick', e.target.checked));

    // Wallpapers
    $('#wp-search').addEventListener('input', (e) => {
      appState.wpSearch = e.target.value;
      renderWallpapersSection();
    });

    $('#wp-groups').addEventListener('click', (e) => {
      const pill = e.target.closest('[data-wp-group]');
      if (!pill) return;
      appState.wpGroup = pill.dataset.wpGroup;
      renderWallpapersSection();
    });

    $('#wallpaper-grid').addEventListener('click', (e) => {
      const card = e.target.closest('[data-wp-uri]');
      if (!card) return;
      applySettingLive('background.pictureUri', card.dataset.wpUri, 'Wallpaper angewendet!');
    });

    $('#btn-wp-add-dir').addEventListener('click', async () => {
      const res = await api.pickWallpaperFolder();
      if (res) {
        appState.wallpapers = { ...res, loaded: true };
        renderWallpapersSection();
        toast('Wallpaper-Ordner hinzugefügt.');
      }
    });

    $('#btn-wp-pick-file').addEventListener('click', async () => {
      const nextState = await api.pickWallpaperImage();
      if (nextState) {
        appState.desktop = nextState;
        refreshUI();
        toast('Eigenes Wallpaper gesetzt!');
      }
    });

    // Presets
    document.body.addEventListener('click', async (e) => {
      const applyBtn = e.target.closest('[data-apply-preset]');
      if (applyBtn) {
        try {
          const res = await api.applyPreset(applyBtn.dataset.applyPreset);
          appState.desktop = res.state;
          if (res.colorSchemes) appState.catalogs.colorSchemes = res.colorSchemes;
          appState.savedStudioThemes = res.savedStudioThemes;
          const activeStudio = res.savedStudioThemes.find((t) => t.themeName === res.state.themes.colorScheme);
          if (activeStudio) appState.studioConfig = { ...activeStudio };
          refreshUI();
          toast('Profil erfolgreich angewendet!');
          showWarnings(res.warnings);
        } catch (err) {
          toast(`Fehler: ${err.message}`, true);
        }
        return;
      }

      const expBtn = e.target.closest('[data-export-preset]');
      if (expBtn) {
        const ok = await api.exportPreset(expBtn.dataset.exportPreset, expBtn.dataset.exportName);
        if (ok) toast('Preset als JSON exportiert.');
        return;
      }

      const delBtn = e.target.closest('[data-delete-preset]');
      if (delBtn) {
        try {
          appState.presets = await api.deletePreset(delBtn.dataset.deletePreset);
          renderPresetsSection();
          toast('Snapshot gelöscht.');
        } catch (err) {
          toast(err.message, true);
        }
      }
    });

    $('#btn-create-snapshot').addEventListener('click', async () => {
      const name = $('#snap-name').value.trim();
      if (!name) {
        toast('Bitte gib dem Snapshot zuerst einen Namen.', true);
        $('#snap-name').focus();
        return;
      }
      const desc = $('#snap-desc').value.trim();
      try {
        const res = await api.createSnapshot(name, desc);
        appState.presets = res.list;
        $('#snap-name').value = '';
        $('#snap-desc').value = '';
        renderPresetsSection();
        toast(`Snapshot „${res.created.name}“ gespeichert!`);
      } catch (err) {
        toast(`Fehler: ${err.message}`, true);
      }
    });

    $('#btn-import-preset').addEventListener('click', async () => {
      try {
        const res = await api.importPreset();
        if (res) {
          appState.presets = res.list;
          renderPresetsSection();
          toast(`Preset „${res.imported.name}“ importiert.`);
        }
      } catch (err) {
        toast(`Import fehlgeschlagen: ${err.message}`, true);
      }
    });
  }

  // --- Bootstrap ---
  async function init() {
    try {
      if (api.onWallpaperThumbsReady) {
        api.onWallpaperThumbsReady((data) => updateWallpaperThumbnails(data));
      }
      const data = await api.bootstrap();
      appState.desktop = data.state;
      appState.catalogs = data.catalogs;
      appState.sysInfo = data.sysInfo;
      appState.studioTemplates = data.studio.templates;
      appState.savedStudioThemes = data.studio.savedThemes;
      appState.presets = data.presets;

      const activeStudio = data.studio.savedThemes.find((t) => t.themeName === data.state.themes.colorScheme);
      appState.studioConfig = activeStudio ? { ...activeStudio } : { ...data.studio.defaultConfig };

      bindEvents();
      refreshUI();
    } catch (err) {
      toast(`Initialisierung fehlgeschlagen: ${err.message}`, true);
    }
  }

  init();
})();