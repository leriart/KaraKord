/* ============================================================================
   KaraKord · motor de tema
   IIFE sin dependencias. Aplica data-tema / data-acento antes de pintar y
   expone window.KaraTheme para que app.js pueda leer y cambiar apariencia.
   ========================================================================== */
(() => {
  'use strict';

  const MODES = ['auto', 'claro', 'oscuro'];
  const STORAGE_THEME = 'karakord.theme';
  const STORAGE_ACCENT = 'karakord.accent';
  const DEFAULT_MODE = 'auto';
  const DEFAULT_ACCENT = 'azul';

  const palettes = [
    { id: 'azul', label: 'Azul cian', swatch: '#38bdf8', swatchDark: '#7dd3fc' },
    { id: 'violeta', label: 'Violeta', swatch: '#8b5cf6', swatchDark: '#cfbcff' },
    { id: 'verde', label: 'Verde esmeralda', swatch: '#10b981', swatchDark: '#6ee7b7' },
    { id: 'ambar', label: 'Ámbar', swatch: '#d97706', swatchDark: '#fcd34d' },
    { id: 'rosa', label: 'Rosa', swatch: '#db2777', swatchDark: '#ffb1c8' },
  ];
  const accentIds = palettes.map((entry) => entry.id);
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');

  const read = (key, allowed, fallback) => {
    try {
      const value = window.localStorage.getItem(key);
      return allowed.includes(value) ? value : fallback;
    } catch {
      return fallback;
    }
  };

  const write = (key, value) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* almacenamiento bloqueado: el tema sigue funcionando en memoria */
    }
  };

  let mode = read(STORAGE_THEME, MODES, DEFAULT_MODE);
  let accent = read(STORAGE_ACCENT, accentIds, DEFAULT_ACCENT);

  const resolve = () => (mode === 'auto' ? (media?.matches ? 'oscuro' : 'claro') : mode);

  const surfaceColor = (resolved) => (resolved === 'oscuro' ? '#111318' : '#fbf9fd');

  const apply = (emit = true) => {
    const root = document.documentElement;
    const resolved = resolve();
    root.dataset.tema = resolved;
    root.dataset.temaModo = mode;
    root.dataset.acento = accent;
    root.style.colorScheme = resolved === 'oscuro' ? 'dark' : 'light';

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', surfaceColor(resolved));

    if (emit) {
      window.dispatchEvent(new CustomEvent('karakord:theme', {
        detail: { mode, accent, resolved },
      }));
    }
  };

  const setMode = (next) => {
    if (!MODES.includes(next)) return mode;
    mode = next;
    write(STORAGE_THEME, mode);
    apply();
    return mode;
  };

  const setAccent = (next) => {
    if (!accentIds.includes(next)) return accent;
    accent = next;
    write(STORAGE_ACCENT, accent);
    apply();
    return accent;
  };

  const cycleAccent = () => setAccent(accentIds[(accentIds.indexOf(accent) + 1) % accentIds.length]);

  const onSystemChange = () => {
    if (mode === 'auto') apply();
  };

  if (media) {
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onSystemChange);
    else if (typeof media.addListener === 'function') media.addListener(onSystemChange);
  }

  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_THEME && MODES.includes(event.newValue)) {
      mode = event.newValue;
      apply();
    } else if (event.key === STORAGE_ACCENT && accentIds.includes(event.newValue)) {
      accent = event.newValue;
      apply();
    }
  });

  apply(false);

  window.KaraTheme = Object.freeze({
    getMode: () => mode,
    setMode,
    getAccent: () => accent,
    setAccent,
    cycleAccent,
    palettes: palettes.map((entry) => ({ ...entry })),
  });
})();
