const app = document.getElementById('app');
const state = {
  user: null,
  csrf: null,
  tab: 'overview',
  timer: null,
  dmChannelId: '',
  dmSignature: '',
  chat: [],
  lastOverview: null,
  guildId: '',
  guilds: [],
  guildsLoaded: false,
  paused: false,
  insightsDays: 7,
  jobsStatus: '',
  privacyUserId: '',
  privacyQuery: '',
  auditFilter: {},
  auditRows: [],
  models: [],
  providers: [],
  providerModels: {},
  providerModelsPending: {},
  providerRoles: {},
  replicateModels: {},
  replicateLast: {},
  replicateSeq: {},
  replicateNeedsConnection: false,
  copilotFlow: null,
  copilotTimer: null,
  copilotProviderId: '',
};
let guildsLoading = null;
let flashTimer = null;
let sidebarResizeHandler = null;
let paletteController = null;
let chromeBound = false;

const TABS = [
  ['overview', 'Resumen'],
  ['insights', 'Actividad'],
  ['servers', 'Servidores'],
  ['jobs', 'Tareas'],
  ['connections', 'Conexiones'],
  ['models', 'Modelos'],
  ['settings', 'Identidad'],
  ['humanity', 'Humanidad'],
  ['gallery', 'Galería'],
  ['knowledge', 'Conocimiento'],
  ['access', 'Acceso'],
  ['privacy', 'Privacidad'],
  ['chats', 'Chats'],
  ['actions', 'Lo que hizo Neisa'],
  ['dms', 'MDs'],
  ['channels', 'Canales'],
  ['memory', 'Memoria'],
  ['capabilities', 'Capacidades'],
  ['voice', 'Voz'],
  ['security', 'Seguridad'],
  ['system', 'Sistema'],
  ['logs', 'Logs'],
  ['playground', 'Playground'],
  ['audit', 'Auditoría'],
  ['users', 'Usuarios'],
];

const TAB_GROUPS = [
  ['Operación', ['overview', 'insights', 'servers', 'jobs', 'channels', 'chats', 'actions', 'dms']],
  ['Contenido', ['gallery']],
  ['Comportamiento', ['settings', 'humanity', 'voice', 'access', 'privacy']],
  ['Sistema', ['connections', 'models', 'capabilities', 'memory', 'security', 'system']],
  ['Avanzado', ['logs', 'playground', 'audit', 'users']],
];

const SCOPED_TABS = new Set(['overview', 'insights', 'servers', 'channels', 'chats', 'memory', 'voice', 'access']);

const TAB_ICONS = {
  overview: 'overview', insights: 'insights', jobs: 'jobs', privacy: 'privacy', servers: 'servers', connections: 'connections', models: 'models', settings: 'settings', humanity: 'humanity', gallery: 'gallery',
  access: 'access', chats: 'dms', actions: 'insights', dms: 'dms', channels: 'channels', memory: 'memory', capabilities: 'capabilities', voice: 'voice', security: 'security', system: 'system',
  logs: 'logs', playground: 'playground', audit: 'audit', users: 'users',
};

const TAB_META = {
  overview: ['Resumen', 'Estado del bot, salud, coste y actividad reciente.'],
  insights: ['Actividad', 'Mensajes, respuestas y coste por día, con los canales más activos.'],
  jobs: ['Tareas', 'Trabajos programados y en curso: estado, intentos y última incidencia.'],
  privacy: ['Privacidad', 'Consentimiento, contadores y exportación de datos por persona.'],
  servers: ['Servidores', 'Todos los servidores donde está el bot, con actividad y accesos.'],
  connections: ['Conexiones', 'Discord, proveedor de IA, modelos y parámetros de generación.'],
  models: ['Modelos', 'Un modelo para cada tarea, los proveedores conectados y GitHub Copilot.'],
  settings: ['Identidad', 'Nombre, tono, personalidad y comportamiento en el chat.'],
  humanity: ['Humanidad', 'Ritmo, atención, iniciativa, relación, acciones, voz y divulgación.'],
  gallery: ['Galería', 'Dibujos que ha hecho, con su petición y su fecha.'],
  access: ['Acceso', 'Servidores, DMs y personas con permisos.'],
  actions: ['Lo que hizo Neisa', 'Envíos, MD, dibujos, reacciones y entradas a voz, con su estado.'],
  chats: ['Chats', 'Todo lo que se habla con el bot en servidores y MD, con adjuntos, búsqueda y paginación.'],
  dms: ['Mensajes directos', 'Conversaciones privadas del bot, en solo lectura, para supervisión.'],
  channels: ['Canales', 'Política de participación por canal.'],
  memory: ['Memoria', 'Hechos, personas, resúmenes y búsqueda.'],
  capabilities: ['Capacidades', 'Herramientas, propuestas y ejecuciones.'],
  voice: ['Voz', 'TTS, STT y llamadas.'],
  security: ['Seguridad', 'Contraseña, 2FA y sesiones.'],
  system: ['Sistema', 'Versión en ejecución, proceso, base de datos y copias de seguridad.'],
  logs: ['Logs', 'Eventos del proceso y errores.'],
  playground: ['Playground', 'Prueba la IA sin tocar Discord.'],
  audit: ['Auditoría', 'Quién cambió qué y cuándo.'],
  users: ['Usuarios', 'Cuentas del dashboard.'],
};

// Tareas que pueden apuntar a un modelo distinto de la conexión principal.
const MODEL_TASKS = [
  ['reply', 'Conversar', 'Lo que escribe en el chat.'],
  ['judge', 'Decidir si participa', 'Evalúa el contexto y decide si responder.'],
  ['agent', 'Agente y herramientas', 'Razona y llama a las herramientas del bot.'],
  ['vision', 'Ver imágenes', 'Describe imágenes y capturas.'],
  ['voice', 'Hablar en voz', 'Redacta lo que se dice en los canales de voz.'],
  ['summary', 'Resúmenes y memoria', 'Resume conversaciones y episodios.'],
  ['extraction', 'Extraer recuerdos', 'Convierte mensajes en hechos recordables.'],
  ['image', 'Generar imágenes', 'Crea dibujos a partir de una descripción.'],
];

// ---------------------------------------------------------------- apariencia

const THEME_MODES = [
  ['auto', 'Automático', 'auto'],
  ['claro', 'Claro', 'sun'],
  ['oscuro', 'Oscuro', 'moon'],
];

const FALLBACK_ACCENTS = [
  { id: 'azul', label: 'Azul cian', swatch: '#38bdf8', swatchDark: '#7dd3fc' },
  { id: 'violeta', label: 'Violeta', swatch: '#8b5cf6', swatchDark: '#cfbcff' },
  { id: 'verde', label: 'Verde esmeralda', swatch: '#10b981', swatchDark: '#6ee7b7' },
  { id: 'ambar', label: 'Ámbar', swatch: '#d97706', swatchDark: '#fcd34d' },
  { id: 'rosa', label: 'Rosa', swatch: '#db2777', swatchDark: '#ffb1c8' },
];

const SHORTCUT_LABEL = /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? '') ? '⌘ K' : 'Ctrl K';

let fallbackTheme = null;

function createFallbackTheme() {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const modes = THEME_MODES.map(([id]) => id);
  const accents = FALLBACK_ACCENTS.map((entry) => entry.id);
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
      /* sin almacenamiento */
    }
  };
  let mode = read('karakord.theme', modes, 'auto');
  let accent = read('karakord.accent', accents, 'azul');
  const resolve = () => (mode === 'auto' ? (media?.matches ? 'oscuro' : 'claro') : mode);
  const apply = (emit = true) => {
    const root = document.documentElement;
    const resolved = resolve();
    root.dataset.tema = resolved;
    root.dataset.temaModo = mode;
    root.dataset.acento = accent;
    root.style.colorScheme = resolved === 'oscuro' ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'oscuro' ? '#111318' : '#fbf9fd');
    if (emit) {
      window.dispatchEvent(new CustomEvent('karakord:theme', { detail: { mode, accent, resolved } }));
    }
  };
  media?.addEventListener?.('change', () => {
    if (mode === 'auto') apply();
  });
  const setMode = (next) => {
    if (!modes.includes(next)) return mode;
    mode = next;
    write('karakord.theme', mode);
    apply();
    return mode;
  };
  const setAccent = (next) => {
    if (!accents.includes(next)) return accent;
    accent = next;
    write('karakord.accent', accent);
    apply();
    return accent;
  };
  apply(false);
  return {
    getMode: () => mode,
    setMode,
    getAccent: () => accent,
    setAccent,
    cycleAccent: () => setAccent(accents[(accents.indexOf(accent) + 1) % accents.length]),
    palettes: FALLBACK_ACCENTS,
  };
}

function themeApi() {
  const api = window.KaraTheme;
  if (api && typeof api.getMode === 'function' && typeof api.setMode === 'function') return api;
  if (!fallbackTheme) fallbackTheme = createFallbackTheme();
  return fallbackTheme;
}

function themeModeLabel(mode) {
  return THEME_MODES.find(([id]) => id === mode)?.[1] ?? 'Automático';
}

function themeModeIcon(mode) {
  return THEME_MODES.find(([id]) => id === mode)?.[2] ?? 'auto';
}

function accentLabel(id) {
  const palettes = themeApi().palettes?.length ? themeApi().palettes : FALLBACK_ACCENTS;
  return palettes.find((entry) => entry.id === id)?.label ?? id;
}

function accentPalettes() {
  const palettes = themeApi().palettes;
  return Array.isArray(palettes) && palettes.length ? palettes : FALLBACK_ACCENTS;
}

function cycleThemeMode() {
  const order = ['auto', 'claro', 'oscuro'];
  const mode = themeApi().getMode();
  return themeApi().setMode(order[(order.indexOf(mode) + 1) % order.length]);
}

// ---------------------------------------------------------------- iconografía

const ICON_PATHS = {
  spark: '<path d="M12 2.5c1.1 5.1 4.4 8.4 9.5 9.5-5.1 1.1-8.4 4.4-9.5 9.5-1.1-5.1-4.4-8.4-9.5-9.5 5.1-1.1 8.4-4.4 9.5-9.5Z"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1.4a2.3 2.3 0 0 0 0-4.6h-1a1.7 1.7 0 0 1 0-3.4H17A4 4 0 0 0 21 9a6.6 6.6 0 0 0-9-6Z"/><circle cx="7.6" cy="10.2" r="1" fill="currentColor" stroke="none"/><circle cx="10.4" cy="6.9" r="1" fill="currentColor" stroke="none"/><circle cx="14.6" cy="7.1" r="1" fill="currentColor" stroke="none"/>',
  auto: '<circle cx="12" cy="12" r="8.2"/><path d="M12 3.8a8.2 8.2 0 0 1 0 16.4Z" fill="currentColor" stroke="none"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M19.1 4.9l-1.6 1.6M6.5 17.5l-1.6 1.6"/>',
  moon: '<path d="M20.4 14.1A8.4 8.4 0 0 1 9.9 3.6 8.5 8.5 0 1 0 20.4 14.1Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  users: '<circle cx="9" cy="8" r="3.4"/><path d="M2.6 20a6.4 6.4 0 0 1 12.8 0M16 5.2a3.4 3.4 0 0 1 0 6M17.6 14.6A6 6 0 0 1 21.4 20"/>',
  logout: '<path d="M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M16 17l5-5-5-5M21 12H9"/>',
  security: '<path d="M12 3 5 6v5c0 4.6 3 8.3 7 10 4-1.7 7-5.4 7-10V6l-7-3Z"/><path d="m9.4 11.6 1.8 1.8 3.5-3.7"/>',
  shield: '<path d="M12 3 5 6v5c0 4.6 3 8.3 7 10 4-1.7 7-5.4 7-10V6l-7-3Z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l2 2M18 5l2 2"/>',
  eye: '<path d="M2.2 12S5.7 6 12 6s9.8 6 9.8 6-3.5 6-9.8 6-9.8-6-9.8-6Z"/><circle cx="12" cy="12" r="2.6"/>',
  'eye-off': '<path d="M3 3l18 18M10.6 6.2A9.9 9.9 0 0 1 12 6c6.3 0 9.8 6 9.8 6a17 17 0 0 1-2.4 3.1M6.3 7.4C3.8 9.2 2.2 12 2.2 12S5.7 18 12 18a9.8 9.8 0 0 0 3.6-.7M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  check: '<path d="m5 12.5 4.2 4.2L19 6.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  alert: '<path d="M12 3 2.8 20h18.4L12 3Z"/><path d="M12 9v5M12 17.2v.1"/>',
  'arrow-right': '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  overview: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/>',
  servers: '<rect x="3" y="4" width="18" height="6.5" rx="2.2"/><rect x="3" y="13.5" width="18" height="6.5" rx="2.2"/><path d="M7 7.2h.1M7 16.8h.1M11 7.2h4M11 16.8h4"/>',
  connections: '<path d="M8 7h11l-3.2-3.2M16 17H5l3.2 3.2"/>',
  models: '<rect x="7" y="7" width="10" height="10" rx="2.4"/><path d="M9.5 2.5V5M14.5 2.5V5M9.5 19v2.5M14.5 19v2.5M2.5 9.5H5M2.5 14.5H5M19 9.5h2.5M19 14.5h2.5"/>',
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h9M17 18h3"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>',
  humanity: '<path d="M20.8 5.7a5 5 0 0 0-7.1 0L12 7.4l-1.7-1.7a5 5 0 1 0-7.1 7.1L12 21l8.8-8.2a5 5 0 0 0 0-7.1Z"/>',
  gallery: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-4.6-4.6L7 20"/>',
  access: '<rect x="3.5" y="10" width="17" height="10.5" rx="3"/><path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3"/><path d="M12 14.5v1.8"/>',
  dms: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4.5 7.5 7.5 5.6 7.5-5.6"/>',
  channels: '<path d="M9.5 3 7 21M17 3l-2.5 18M4 9h17M3 15h17"/>',
  memory: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6M4 11.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  capabilities: '<path d="M13 2.5 4.5 14H10l-1 7.5L18.5 10H13l1-7.5Z"/>',
  voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/>',
  logs: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  playground: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  audit: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-3-2-2 2-2-2-2 2-3-2V4a1 1 0 0 1 1-1Z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  system: '<rect x="3" y="4" width="18" height="12.5" rx="2.4"/><path d="M8 20.5h8M12 16.5v4M7 8h4M7 11h7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  pause: '<rect x="7" y="5" width="3.5" height="14" rx="1.2"/><rect x="13.5" y="5" width="3.5" height="14" rx="1.2"/>',
  play: '<path d="M8 5.2v13.6L19 12 8 5.2Z"/>',
  insights: '<path d="M4 20V4M4 20h16"/><path d="M7.5 16.5v-4M11.5 16.5V9M15.5 16.5v-6M19.5 16.5V7"/>',
  jobs: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h5M8 17h3"/>',
  privacy: '<path d="M12 3 5 6v5c0 4.6 3 8.3 7 10 4-1.7 7-5.4 7-10V6l-7-3Z"/><circle cx="12" cy="10.4" r="2.4"/><path d="M8.2 16.4a4 4 0 0 1 7.6 0"/>',
  filter: '<path d="M4 5h16l-6.2 7.4V20l-3.6-2v-5.6L4 5Z"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5M4 5v4h4M4 13a8 8 0 0 0 14.3 4.3L20 15.5M20 19v-4h-4"/>',
};

function icon(name, extraClass = '') {
  const paths = ICON_PATHS[name] ?? ICON_PATHS.spark;
  return `<svg class="icon${extraClass ? ` ${extraClass}` : ''}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

function canManage() {
  return state.user?.role === 'admin' || state.user?.role === 'owner';
}

// Pestañas cuyas rutas exigen admin: un visor no las ve en el menú.
const ADMIN_TABS = new Set([
  'chats',
  'actions',
  'jobs',
  'privacy',
  'models',
  'dms',
  'connections',
  'memory',
  'logs',
  'audit',
  'playground',
]);

function visibleTabs() {
  const admin = canManage();
  return TABS
    .filter(([id]) => {
      if (id === 'users') return state.user?.role === 'owner';
      if (ADMIN_TABS.has(id)) return admin;
      return true;
    })
    .map(([id, label]) => ({
      id,
      label,
      icon: TAB_ICONS[id] ?? 'spark',
      group: TAB_GROUPS.find(([, ids]) => ids.includes(id))?.[0] ?? 'Panel',
    }));
}

function pauseButtonMarkup() {
  const label = state.paused ? 'Reanudar bot' : 'Pausar bot';
  return `<button class="icon-btn pause-toggle" type="button" data-action="toggle-pause" aria-pressed="${state.paused}" aria-label="${label}" title="${label}">${icon(state.paused ? 'play' : 'pause')}</button>`;
}

function pauseBannerMarkup() {
  if (!state.paused) return '';
  return `<div class="pause-banner" role="status">
      <div class="pause-banner-text">${icon('pause')}<span>KaraKord está en pausa: escucha y recuerda, pero no responde ni toma la iniciativa.</span></div>
      ${canManage() ? `<button class="btn small primary" type="button" data-action="toggle-pause">${icon('play')} Reanudar</button>` : ''}
    </div>`;
}

function syncPauseControls() {
  const slot = document.getElementById('pause-slot');
  if (slot) slot.innerHTML = pauseBannerMarkup();
  document.querySelectorAll('.pause-toggle').forEach((button) => {
    const label = state.paused ? 'Reanudar bot' : 'Pausar bot';
    button.setAttribute('aria-pressed', String(state.paused));
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.innerHTML = icon(state.paused ? 'play' : 'pause');
  });
  const pill = document.querySelector('.session-pill');
  if (pill) {
    pill.classList.toggle('paused', state.paused);
    pill.innerHTML = `<span class="dot ${state.paused ? 'warn' : 'good'}"></span><span>${state.paused ? 'En pausa' : 'Sesión activa'}</span>`;
  }
}

async function loadPauseState() {
  try {
    const data = await api('/api/control');
    state.paused = data?.paused === true;
  } catch {
    /* El control global puede no estar disponible para viewers o backends antiguos. */
  }
  return state.paused;
}

/** Revisa las listas de IDs: marca inválidos, quita duplicados y avisa con claridad. */
function checkAccessLists(form) {
  const labels = {
    'access.guildWhitelist': 'Servidores permitidos',
    'access.dmWhitelist': 'Usuarios permitidos por MD',
    'access.adminUsers': 'Administradores',
    'access.ownerUsers': 'Owners',
    'access.nsfwChannels': 'Canales NSFW',
  };
  for (const [path, label] of Object.entries(labels)) {
    const field = form.querySelector(`[data-path="${path}"]`);
    if (!field) continue;
    const lines = field.value.split('\n').map((line) => line.trim()).filter(Boolean);
    const invalid = lines.filter((line) => !/^[0-9]{10,25}$/.test(line));
    if (invalid.length) {
      const sample = invalid.slice(0, 3).map((line) => `«${line.slice(0, 30)}»`).join(', ');
      flash(`${label}: ID no válido ${sample}. Usa solo números (10 a 25 dígitos), uno por línea.`, 'error');
      field.focus();
      return false;
    }
    const unique = [...new Set(lines)];
    if (unique.length !== lines.length) {
      field.value = unique.join('\n');
      flash(`${label}: había ${lines.length - unique.length} ID(s) repetido(s); se quitaron. Pulsa guardar de nuevo.`, 'warn');
      return false;
    }
  }
  return true;
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function fmtCents(value) {
  const n = Number(value ?? 0);
  return n.toFixed(2) + ' ¢';
}

function fmtUptime(seconds) {
  const s = Number(seconds ?? 0);
  if (s < 60) return s + ' s';
  if (s < 3600) return Math.round(s / 60) + ' min';
  if (s < 86400) return (s / 3600).toFixed(1) + ' h';
  return (s / 86400).toFixed(1) + ' d';
}

function fmtBytes(value) {
  const bytes = Number(value ?? 0);
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && size >= 1024; index += 1) {
    size /= 1024;
    unit = units[index];
  }
  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${unit}`;
}

function fmtTime(ms) {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

function selectedServer() {
  return (state.guilds ?? []).find((guild) => guild.id === state.guildId) ?? null;
}

function serverQuery(extra = {}) {
  const params = new URLSearchParams();
  if (state.guildId) params.set('guildId', state.guildId);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

function serverLabel(guildId, empty = 'Sin servidor') {
  if (!guildId) return empty;
  return (state.guilds ?? []).find((guild) => guild.id === guildId)?.name ?? guildId;
}

function serverOptions() {
  return `<option value="">Todos los servidores</option>${(state.guilds ?? []).map((guild) => `<option value="${esc(guild.id)}" ${guild.id === state.guildId ? 'selected' : ''}>${esc(guild.name)}${guild.connected ? '' : ' (desconectado)'}</option>`).join('')}`;
}

function flash(message, kind = 'ok') {
  const box = document.getElementById('flash');
  if (!box) return;
  if (flashTimer) clearTimeout(flashTimer);
  const tone = kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : 'ok';
  const glyph = tone === 'ok' ? 'check' : 'alert';
  box.innerHTML = `<div class="notice ${tone} snackbar" role="${tone === 'error' ? 'alert' : 'status'}">${icon(glyph)}<span>${esc(message)}</span></div>`;
  flashTimer = setTimeout(() => {
    if (box) box.innerHTML = '';
  }, 5200);
}

function stopCopilotPolling(clearFlow = false) {
  if (state.copilotTimer) {
    clearTimeout(state.copilotTimer);
    state.copilotTimer = null;
  }
  if (clearFlow) state.copilotFlow = null;
}

async function api(path, options = {}) {
  const init = { method: options.method ?? 'GET', credentials: 'same-origin', headers: { ...(options.headers ?? {}) } };
  if (options.body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  if (state.csrf && init.method !== 'GET') init.headers['x-csrf-token'] = state.csrf;
  const response = await fetch(path, init);
  if (response.status === 401 && path !== '/api/login') {
    state.user = null;
    renderLogin('Tu sesión expiró. Vuelve a entrar.');
    throw new Error('No autenticado');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function setPath(target, path, value) {
  const parts = path.split('.');
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (typeof cursor[key] !== 'object' || cursor[key] === null) cursor[key] = {};
    cursor = cursor[key];
  }
  cursor[parts[parts.length - 1]] = value;
}

function renderLogin(error) {
  clearInterval(state.timer);
  state.timer = null;
  stopCopilotPolling(true);
  closeChromeOverlays();
  document.body.classList.remove('drawer-open', 'modal-open');
  document.title = 'KaraKord · Acceso';
  const mode = themeApi().getMode();
  const accent = themeApi().getAccent();
  const accents = accentPalettes();
  app.innerHTML = `
    <main id="main" class="login-wrap" tabindex="-1">
      <div class="login-atmosphere" aria-hidden="true"></div>
      <div class="login-shell">
        <div class="login-top">
          <span class="login-secure">${icon('shield')} Acceso privado</span>
          <button class="icon-btn" type="button" data-theme-toggle aria-label="Cambiar tema (${esc(themeModeLabel(mode))})" title="Cambiar tema">${icon(themeModeIcon(mode))}</button>
        </div>
        <section class="login-card" aria-labelledby="login-title">
          <div class="login-brand">
            <span class="logo-badge">${icon('spark')}</span>
            <div class="brand-text"><strong>KaraKord</strong><small>Consola de control</small></div>
          </div>
          <h1 id="login-title">Bienvenido de nuevo</h1>
          <p class="login-lead">Supervisa la persona digital, sus servidores, su memoria y su seguridad desde un único lugar.</p>
          ${error ? `<div class="notice error login-error" role="alert">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
          <form class="login-form" data-form="login">
            <label class="field">
              <span>Usuario</span>
              <input name="username" value="owner" autocomplete="username" autocapitalize="none" spellcheck="false" autofocus required />
            </label>
            <label class="field">
              <span>Contraseña</span>
              <span class="input-with-action">
                <input id="login-password" name="password" type="password" autocomplete="current-password" required />
                <button class="input-action" type="button" data-action="toggle-password" data-target="login-password" aria-label="Mostrar contraseña" aria-pressed="false">${icon('eye')}</button>
              </span>
            </label>
            <label class="field">
              <span>Código 2FA <em class="field-optional">opcional</em></span>
              <input name="code" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="one-time-code" placeholder="123 456" />
              <small class="field-hint">Solo si tu cuenta tiene activado el segundo factor.</small>
            </label>
            <button class="btn primary login-submit" type="submit">Entrar ${icon('arrow-right')}</button>
          </form>
          <div class="login-foot">
            <span class="status-pill"><span class="dot good"></span>Sesión cifrada</span>
            <span class="login-accent-label">Color</span>
            <div class="login-accents" role="group" aria-label="Color de acento">
              ${accents.map((entry) => `<button type="button" class="accent-dot-btn ${entry.id === accent ? 'active' : ''}" data-accent-set="${esc(entry.id)}" aria-label="Acento ${esc(entry.label)}" aria-pressed="${entry.id === accent}"><span class="swatch swatch-${esc(entry.id)}"></span></button>`).join('')}
            </div>
          </div>
        </section>
        <p class="login-legal">KaraKord · Los accesos y los cambios quedan auditados.</p>
      </div>
    </main>`;
  const username = app.querySelector('input[name="username"]');
  if (username) requestAnimationFrame(() => { if (document.body.contains(username)) username.focus({ preventScroll: true }); });
  syncAppearanceControls();
}

function appearanceMenuMarkup() {
  const mode = themeApi().getMode();
  const accent = themeApi().getAccent();
  const accents = accentPalettes();
  return `
    <div class="menu-popover appearance-menu" id="appearance-menu" role="dialog" aria-label="Apariencia" hidden>
      <div class="menu-heading">
        <div><strong>Apariencia</strong><small>Ajusta el tema y el acento</small></div>
        <button class="icon-btn small" type="button" data-popover-close aria-label="Cerrar apariencia">${icon('x')}</button>
      </div>
      <div class="menu-section">
        <span class="menu-label">Tema</span>
        <div class="segmented" role="group" aria-label="Tema de la interfaz">
          ${THEME_MODES.map(([id, label, glyph]) => `<button type="button" class="${mode === id ? 'active' : ''}" data-theme-mode="${id}" aria-pressed="${mode === id}">${icon(glyph)}<span>${label}</span></button>`).join('')}
        </div>
        <p class="menu-hint">«Automático» sigue la preferencia del sistema.</p>
      </div>
      <div class="menu-section">
        <span class="menu-label">Color de acento</span>
        <div class="accent-grid" role="group" aria-label="Color de acento">
          ${accents.map((entry) => `<button type="button" class="accent-option ${accent === entry.id ? 'active' : ''}" data-accent-set="${esc(entry.id)}" aria-pressed="${accent === entry.id}"><span class="swatch swatch-${esc(entry.id)}" aria-hidden="true"></span><span class="accent-name">${esc(entry.label)}</span>${accent === entry.id ? icon('check', 'accent-check') : ''}</button>`).join('')}
        </div>
      </div>
    </div>`;
}

function userMenuMarkup() {
  const initial = (state.user?.username ?? '?').slice(0, 1).toUpperCase();
  return `
    <div class="menu-popover user-menu" id="user-menu" role="dialog" aria-label="Cuenta y sesión" hidden>
      <div class="user-card">
        <span class="avatar avatar-lg">${esc(initial)}</span>
        <div class="user-card-text"><strong>${esc(state.user?.username ?? '')}</strong><small>${esc(state.user?.role ?? '')}</small></div>
        <span class="badge good">activo</span>
      </div>
      <div class="menu-status"><span class="dot good"></span><span>Sesión activa</span><span class="menu-status-note">CSRF protegido</span></div>
      <div class="menu-separator" role="presentation"></div>
      <button class="menu-item" type="button" data-tab="security">${icon('security')}<span class="menu-item-text"><strong>Seguridad</strong><small>Sesiones, contraseña y 2FA</small></span>${icon('arrow-right', 'menu-arrow')}</button>
      <button class="menu-item" type="button" data-action="logout">${icon('logout')}<span class="menu-item-text"><strong>Cerrar sesión</strong><small>Salir de este dispositivo</small></span></button>
    </div>`;
}

function paletteMarkup() {
  return `
    <div class="palette" id="command-palette" hidden>
      <div class="palette-scrim" data-palette-close aria-hidden="true"></div>
      <div class="palette-dialog" role="dialog" aria-modal="true" aria-labelledby="palette-title">
        <h2 class="sr-only" id="palette-title">Búsqueda rápida</h2>
        <div class="palette-search-row">
          ${icon('search')}
          <input id="palette-input" type="search" role="combobox" aria-expanded="false" aria-controls="palette-list" aria-autocomplete="list" placeholder="Buscar secciones y acciones…" autocomplete="off" spellcheck="false" />
          <button class="icon-btn small" type="button" data-palette-close aria-label="Cerrar búsqueda">${icon('x')}</button>
        </div>
        <div class="palette-list" id="palette-list" role="listbox" aria-labelledby="palette-title"></div>
        <div class="palette-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> navegar</span>
          <span><kbd>Enter</kbd> abrir</span>
          <span><kbd>Esc</kbd> cerrar</span>
        </div>
      </div>
    </div>`;
}

function renderShell() {
  const tabs = visibleTabs();
  const meta = TAB_META[state.tab] ?? ['Panel', ''];
  document.title = `KaraKord · ${meta[0]}`;
  if (state.user && location.hash.slice(1) !== state.tab) {
    history.replaceState(null, '', `#${state.tab}`);
  }
  const initial = (state.user?.username ?? '?').slice(0, 1).toUpperCase();
  const group = TAB_GROUPS.find(([, ids]) => ids.includes(state.tab))?.[0] ?? 'Panel';
  const mode = themeApi().getMode();
  const accent = themeApi().getAccent();
  app.innerHTML = `
    <div class="shell">
      <aside class="sidebar" id="sidebar" aria-label="Navegación principal">
        <div class="brand">
          <span class="logo-badge">${icon('spark')}</span>
          <div class="brand-text"><strong>KaraKord</strong><small>Panel de control</small></div>
          <button class="icon-btn small sidebar-close" type="button" data-drawer-close aria-label="Cerrar menú">${icon('x')}</button>
        </div>
        <nav class="tabs" aria-label="Secciones del panel">
          ${TAB_GROUPS.map(([grupo, ids]) => {
            const visibles = tabs.filter((tab) => ids.includes(tab.id));
            if (visibles.length === 0) return '';
            return `<div class="nav-grupo" role="presentation">${grupo}</div>` + visibles
              .map((tab) => {
                const active = state.tab === tab.id;
                return `<button type="button" data-tab="${tab.id}" class="${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}><span class="ico">${icon(tab.icon)}</span><span class="nav-label">${esc(tab.label)}</span></button>`;
              })
              .join('');
          }).join('')}
        </nav>
        <div class="sidebar-foot">
          <div class="who">
            <span class="avatar">${esc(initial)}</span>
            <div class="who-text"><strong>${esc(state.user?.username ?? '')}</strong><small>${esc(state.user?.role ?? '')}</small></div>
          </div>
          <button class="btn ghost small sidebar-logout" type="button" data-action="logout">${icon('logout')} Salir</button>
        </div>
      </aside>
      <div class="content">
        <header class="top" role="banner">
          <button class="icon-btn btn-menu" type="button" data-action="menu" aria-label="Abrir menú de navegación" aria-controls="sidebar" aria-expanded="false">${icon('menu')}</button>
          <div class="top-title">
            <span class="eyebrow">${esc(group)}</span>
            <h1 id="page-title">${esc(meta[0])}</h1>
            <p class="hint">${esc(meta[1])}</p>
          </div>
          <div class="top-tools">
            <div class="top-search-group">
              <button class="search-trigger" type="button" data-action="palette-open" aria-label="Buscar secciones y acciones" aria-keyshortcuts="Control+K Meta+K">${icon('search')}<span class="search-label">Buscar…</span><kbd class="kbd">${SHORTCUT_LABEL}</kbd></button>
              ${SCOPED_TABS.has(state.tab) ? `<label class="server-filter"><span>Servidor</span><select id="server-filter" data-server-filter aria-label="Filtrar por servidor">${serverOptions()}</select></label>` : ''}
            </div>
            <div class="top-actions">
              <span class="status-pill session-pill ${state.paused ? 'paused' : ''}" role="status"><span class="dot ${state.paused ? 'warn' : 'good'}"></span><span>${state.paused ? 'En pausa' : 'Sesión activa'}</span></span>
              ${canManage() ? pauseButtonMarkup() : ''}
              <button class="icon-btn theme-cycle" type="button" data-theme-toggle aria-label="Cambiar tema (${esc(themeModeLabel(mode))})" title="Tema: ${esc(themeModeLabel(mode))}">${icon(themeModeIcon(mode))}</button>
              <div class="menu-anchor">
                <button class="icon-btn appearance-button" type="button" data-action="appearance-menu" data-appearance-button aria-haspopup="dialog" aria-expanded="false" aria-controls="appearance-menu" aria-label="Apariencia: ${esc(themeModeLabel(mode))}, acento ${esc(accentLabel(accent))}" title="Apariencia">
                  ${icon('palette')}<span class="accent-indicator" aria-hidden="true"></span>
                </button>
                ${appearanceMenuMarkup()}
              </div>
              <div class="menu-anchor">
                <button class="avatar-btn" type="button" data-action="user-menu" aria-haspopup="dialog" aria-expanded="false" aria-controls="user-menu" aria-label="Cuenta de ${esc(state.user?.username ?? 'usuario')}"><span class="avatar">${esc(initial)}</span></button>
                ${userMenuMarkup()}
              </div>
            </div>
          </div>
        </header>
        <div id="pause-slot" class="pause-slot">${pauseBannerMarkup()}</div>
        <div id="flash" class="snackbar-host" aria-live="polite" aria-atomic="true"></div>
        <main id="main" tabindex="-1">
          <div class="panel">
            <div class="skeleton-grid" aria-hidden="true">
              <div class="skeleton skeleton-kpi"></div><div class="skeleton skeleton-kpi"></div><div class="skeleton skeleton-kpi"></div><div class="skeleton skeleton-kpi"></div>
              <div class="skeleton skeleton-line wide"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line"></div>
            </div>
            <p class="sr-only">Cargando sección</p>
          </div>
        </main>
      </div>
    </div>
    <div class="sidebar-overlay" data-action="menu-close" hidden></div>
    ${paletteMarkup()}`;
  wireShellMenu();
  wireShellChrome();
  syncAppearanceControls();
  syncPauseControls();
  requestAnimationFrame(() => {
    const activeTab = document.querySelector('.tabs [aria-current="page"]');
    activeTab?.scrollIntoView({ block: 'nearest' });
  });
  void loadServerFilter();
}

/**
 * Menú lateral en móvil. El overlay tapa el contenido y el drawer sube un
 * nivel por encima; el layout usa los tokens de capa del design system.
 */
function wireShellMenu() {
  const sidebar = document.querySelector('.sidebar');
  const overlay = document.querySelector('.sidebar-overlay');
  if (!sidebar || !overlay) return;
  const menuButtons = () => document.querySelectorAll('[data-action="menu"]');
  const open = () => {
    closeMenuPopovers();
    sidebar.classList.add('abierto');
    overlay.hidden = false;
    menuButtons().forEach((button) => button.setAttribute('aria-expanded', 'true'));
    document.body.classList.add('drawer-open');
    const first = sidebar.querySelector('[data-tab]');
    requestAnimationFrame(() => { if (sidebar.classList.contains('abierto')) first?.focus({ preventScroll: true }); });
  };
  menuButtons().forEach((button) => button.addEventListener('click', open));
  overlay.addEventListener('click', () => closeSidebar({ restoreFocus: true }));
  sidebar.querySelectorAll('[data-tab]').forEach((button) => button.addEventListener('click', () => closeSidebar()));
  sidebar.querySelectorAll('[data-drawer-close]').forEach((button) => button.addEventListener('click', () => closeSidebar({ restoreFocus: true })));
  if (sidebarResizeHandler) window.removeEventListener('resize', sidebarResizeHandler);
  sidebarResizeHandler = () => {
    if (window.innerWidth > 900) closeSidebar();
  };
  window.addEventListener('resize', sidebarResizeHandler);
}

function wireShellChrome() {
  const pairs = [
    ['[data-action="appearance-menu"]', 'appearance-menu'],
    ['[data-action="user-menu"]', 'user-menu'],
  ];
  pairs.forEach(([selector, id]) => {
    const button = document.querySelector(selector);
    const menu = document.getElementById(id);
    if (!button || !menu) return;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const willOpen = menu.hidden;
      closeMenuPopovers(menu);
      menu.hidden = !willOpen;
      button.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) {
        const first = menu.querySelector('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        requestAnimationFrame(() => first?.focus({ preventScroll: true }));
      }
    });
    menu.querySelectorAll('[data-popover-close]').forEach((closeButton) => {
      closeButton.addEventListener('click', () => {
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        button.focus({ preventScroll: true });
      });
    });
  });
  wireCommandPalette();
}

function closeMenuPopovers(except = null) {
  document.querySelectorAll('.menu-popover').forEach((menu) => {
    if (menu !== except) menu.hidden = true;
  });
  document.querySelectorAll('[aria-haspopup="dialog"][aria-expanded="true"]').forEach((button) => {
    if (except && button.getAttribute('aria-controls') === except.id) return;
    button.setAttribute('aria-expanded', 'false');
  });
}

function closeSidebar(options = {}) {
  const sidebar = document.querySelector('.sidebar');
  const overlay = document.querySelector('.sidebar-overlay');
  if (!sidebar) return;
  const wasOpen = sidebar.classList.contains('abierto');
  sidebar.classList.remove('abierto');
  sidebar.style.removeProperty('z-index');
  if (overlay) overlay.hidden = true;
  document.body.classList.remove('drawer-open');
  document.querySelectorAll('[data-action="menu"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  if (wasOpen && options.restoreFocus) document.querySelector('[data-action="menu"]')?.focus({ preventScroll: true });
}

function closeChromeOverlays() {
  closeMenuPopovers();
  if (paletteController) paletteController.close(false);
  closeSidebar();
}

function syncAppearanceControls() {
  const api = themeApi();
  const mode = api.getMode();
  const accent = api.getAccent();
  document.querySelectorAll('[data-theme-mode]').forEach((button) => {
    const active = button.dataset.themeMode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('[data-accent-set]').forEach((button) => {
    const active = button.dataset.accentSet === accent;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    button.innerHTML = icon(themeModeIcon(mode));
    button.setAttribute('aria-label', `Cambiar tema (${themeModeLabel(mode)})`);
    button.setAttribute('title', `Tema: ${themeModeLabel(mode)}`);
  });
  document.querySelectorAll('[data-appearance-button]').forEach((button) => {
    button.setAttribute('aria-label', `Apariencia: ${themeModeLabel(mode)}, acento ${accentLabel(accent)}`);
  });
}

function openCommandPalette() {
  paletteController?.open();
}

function closeCommandPalette(restore = true) {
  paletteController?.close(restore);
}

function wireCommandPalette() {
  const root = document.getElementById('command-palette');
  const input = root?.querySelector('#palette-input');
  const list = root?.querySelector('#palette-list');
  const dialog = root?.querySelector('.palette-dialog');
  if (!root || !input || !list || !dialog) {
    paletteController = null;
    return;
  }
  const tabs = visibleTabs();
  let results = tabs;
  let index = 0;
  let lastFocus = null;

  const normalize = (value) => String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const render = () => {
    const term = normalize(input.value.trim());
    const score = (tab) => {
      if (!term) return 0;
      const label = normalize(tab.label);
      const id = normalize(tab.id);
      const group = normalize(tab.group);
      if (label === term) return 0;
      if (label.startsWith(term)) return 1;
      if (label.includes(term)) return 2;
      if (id.includes(term)) return 3;
      if (group.includes(term)) return 4;
      return 5;
    };
    results = tabs
      .filter((tab) => !term || normalize(`${tab.label} ${tab.group} ${tab.id}`).includes(term))
      .sort((a, b) => score(a) - score(b));
    if (index >= results.length) index = Math.max(0, results.length - 1);
    list.innerHTML = results.map((tab, position) => `
      <button class="palette-item ${position === index ? 'is-active' : ''}" type="button" role="option" id="palette-opt-${tab.id}" aria-selected="${position === index}" data-tab="${tab.id}">
        <span class="palette-item-icon">${icon(tab.icon)}</span>
        <span class="palette-item-text"><strong>${esc(tab.label)}</strong><small>${esc(tab.group)}</small></span>
        <span class="palette-item-hint">${position === index ? '↵' : ''}</span>
      </button>`).join('') || `<div class="palette-empty">${icon('search')}<p>Sin resultados para «${esc(input.value.trim())}»</p></div>`;
    const active = results[index];
    if (active) input.setAttribute('aria-activedescendant', `palette-opt-${active.id}`);
    else input.removeAttribute('aria-activedescendant');
  };

  const open = () => {
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeMenuPopovers();
    closeSidebar();
    input.value = '';
    index = 0;
    render();
    root.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => {
      if (root.hidden) return;
      input.focus({ preventScroll: true });
    });
  };

  const close = (restore = true) => {
    if (root.hidden) return;
    root.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('modal-open');
    if (restore && lastFocus instanceof HTMLElement && document.contains(lastFocus)) {
      lastFocus.focus({ preventScroll: true });
    }
  };

  const choose = (tab) => {
    if (!tab) return;
    close(false);
    setTab(tab.id);
  };

  input.addEventListener('input', () => {
    index = 0;
    render();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (results.length) {
        index = (index + 1) % results.length;
        render();
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length) {
        index = (index - 1 + results.length) % results.length;
        render();
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(results[index]);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });

  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusables = [...root.querySelectorAll('button:not([disabled]), input, [href], [tabindex]:not([tabindex="-1"])')]
      .filter((node) => !node.hidden && node.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  list.addEventListener('pointerover', (event) => {
    const item = event.target.closest('.palette-item');
    if (!item) return;
    const next = results.findIndex((tab) => tab.id === item.dataset.tab);
    if (next >= 0 && next !== index) {
      index = next;
      render();
    }
  });

  root.querySelectorAll('[data-palette-close]').forEach((button) => {
    button.addEventListener('click', () => close());
  });

  document.querySelectorAll('[data-action="palette-open"]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      open();
    });
  });

  paletteController = {
    open,
    close,
    isOpen: () => !root.hidden,
  };
}

function bindGlobalChrome() {
  if (chromeBound) return;
  chromeBound = true;

  document.addEventListener('keydown', (event) => {
    const key = (event.key ?? '').toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'k') {
      if (!document.getElementById('command-palette')) return;
      event.preventDefault();
      if (paletteController?.isOpen()) closeCommandPalette();
      else openCommandPalette();
      return;
    }
    if (event.key !== 'Escape') return;
    const lightbox = document.querySelector('.lightbox');
    if (lightbox) {
      lightbox.remove();
      return;
    }
    if (paletteController?.isOpen()) {
      closeCommandPalette();
      return;
    }
    if (document.querySelector('.menu-popover:not([hidden])')) {
      closeMenuPopovers();
      return;
    }
    if (document.querySelector('.sidebar.abierto')) closeSidebar({ restoreFocus: true });
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.menu-anchor')) closeMenuPopovers();
  });

  document.addEventListener('click', (event) => {
    const themeToggle = event.target.closest('[data-theme-toggle]');
    if (themeToggle) {
      cycleThemeMode();
      syncAppearanceControls();
      return;
    }
    const modeButton = event.target.closest('[data-theme-mode]');
    if (modeButton) {
      themeApi().setMode(modeButton.dataset.themeMode);
      syncAppearanceControls();
      return;
    }
    const accentButton = event.target.closest('[data-accent-set]');
    if (accentButton) {
      themeApi().setAccent(accentButton.dataset.accentSet);
      syncAppearanceControls();
      return;
    }
    const passwordButton = event.target.closest('[data-action="toggle-password"]');
    if (passwordButton) {
      const input = document.getElementById(passwordButton.dataset.target);
      if (input) {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        passwordButton.setAttribute('aria-pressed', String(show));
        passwordButton.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
        passwordButton.innerHTML = icon(show ? 'eye-off' : 'eye');
        input.focus({ preventScroll: true });
      }
      event.preventDefault();
    }
  });

  window.addEventListener('karakord:theme', () => syncAppearanceControls());
}

async function ensureServerList() {
  if (!state.guildsLoaded) await loadServerFilter();
}

async function loadServerFilter() {
  const picker = document.getElementById('server-filter');
  if (!picker) return;
  if (guildsLoading) return guildsLoading;
  guildsLoading = (async () => {
    try {
      const data = await api('/api/servers');
      state.guilds = data.guilds ?? [];
      state.guildsLoaded = true;
      if (state.guildId && !state.guilds.some((guild) => guild.id === state.guildId)) state.guildId = '';
      picker.innerHTML = serverOptions();
    } catch {
      picker.innerHTML = '<option value="">Todos los servidores</option>';
    }
  })();
  try {
    await guildsLoading;
  } finally {
    guildsLoading = null;
  }
}

function setTab(tab) {
  if (!TAB_META[tab]) tab = 'overview';
  closeChromeOverlays();
  state.tab = tab;
  document.title = `KaraKord · ${TAB_META[tab][0]}`;
  if (location.hash.slice(1) !== tab) {
    history.replaceState(null, '', `#${tab}`);
  }
  clearInterval(state.timer);
  state.timer = null;
  stopCopilotPolling(true);
  renderShell();
  void loadTab();
}

async function loadTab() {
  const main = document.getElementById('main');
  if (!main) return;
  try {
    switch (state.tab) {
      case 'overview': await renderOverview(main); break;
      case 'insights': await renderInsights(main); break;
      case 'servers': await renderServers(main); break;
      case 'jobs': await renderJobs(main); break;
      case 'privacy': await renderPrivacy(main); break;
      case 'settings': await renderSettings(main); break;
      case 'humanity': await renderHumanity(main); break;
      case 'gallery': await renderGallery(main); break;
      case 'knowledge': await renderKnowledge(main); break;
      case 'connections': await renderConnections(main); break;
      case 'models': await renderModels(main); break;
      case 'access': await renderAccess(main); break;
      case 'chats': await renderChats(main); break;
      case 'actions': await renderActions(main); break;
      case 'dms': await renderDms(main); break;
      case 'channels': await renderChannels(main); break;
      case 'memory': await renderMemory(main); break;
      case 'capabilities': await renderCapabilities(main); break;
      case 'voice': await renderVoice(main); break;
      case 'security': await renderSecurity(main); break;
      case 'system': await renderSystem(main); break;
      case 'logs': await renderLogs(main); break;
      case 'playground': renderPlayground(main); break;
      case 'audit': await renderAudit(main); break;
      case 'users': await renderUsers(main); break;
      default: main.innerHTML = '<div class="panel">Pestaña desconocida.</div>';
    }
  } catch (error) {
    main.innerHTML = `<div class="panel"><div class="notice error">${esc(error.message || String(error))}</div></div>`;
  }
  applyReadOnly(main);
}

/**
 * Un visor solo consulta: los formularios se muestran con sus valores, pero
 * sin poder enviarse, y un aviso explica por qué. El servidor sigue siendo
 * quien decide; esto solo evita errores 403 confusos.
 */
function applyReadOnly(main) {
  if (canManage() || !state.user) return;
  const forms = main.querySelectorAll('form[data-form]');
  if (forms.length === 0) return;
  for (const form of forms) {
    for (const control of form.querySelectorAll('input, select, textarea, button')) {
      control.disabled = true;
    }
  }
  if (!main.querySelector('.readonly-notice')) {
    main.insertAdjacentHTML(
      'afterbegin',
      `<div class="notice readonly-notice" role="note">${icon('lock')}<span>Tu cuenta es de solo lectura: puedes consultar esta sección, pero no cambiarla.</span></div>`,
    );
  }
}

// ----------------------------------------------------------------- galería

async function renderKnowledge(main) {
  main.innerHTML = '<div class="panel"><div class="empty">Cargando conocimiento…</div></div>';
  let data;
  try {
    data = await api('/api/knowledge' + serverQuery());
  } catch (error) {
    main.innerHTML = `<div class="panel"><div class="notice error">${esc(error.message)}</div></div>`;
    return;
  }
  if (data.available === false) {
    main.innerHTML = '<div class="panel"><h2>Base de conocimiento</h2><div class="empty">No disponible en este momento.</div></div>';
    return;
  }
  const docs = data.documents ?? [];
  main.innerHTML = `
    <div class="panel">
      <h2>Base de conocimiento</h2>
      <p class="hint">Normas, guías y documentos que Neisa consulta antes de responder. Se indexan por significado, no por palabra exacta.</p>
      <form id="knowledge-form" class="filters">
        <input id="knowledge-title" type="text" placeholder="Título del documento" maxlength="200" required />
        <input id="knowledge-source" type="text" placeholder="Fuente (opcional)" maxlength="300" />
        <textarea id="knowledge-text" rows="8" placeholder="Pega aquí las normas o el documento completo…" required></textarea>
        <button class="btn" type="submit">Guardar e indexar</button>
      </form>
      <div class="notice" id="knowledge-status" hidden></div>
      <h3>${docs.length} documento${docs.length === 1 ? '' : 's'}</h3>
      <div class="list">
        ${docs.length === 0 ? '<div class="empty">Todavía no hay documentos.</div>' : docs.map((doc) => `
          <div class="list-item">
            <div>
              <strong>${esc(doc.title)}</strong>
              <div class="hint">${esc(doc.source || 'sin fuente')} · ${doc.chunks} fragmento${doc.chunks === 1 ? '' : 's'} · ${esc(fmtTime(doc.createdAt))}</div>
            </div>
            <button class="btn small ghost danger" data-knowledge-delete="${esc(doc.documentId)}">Borrar</button>
          </div>`).join('')}
      </div>
    </div>`;

  const status = document.getElementById('knowledge-status');
  document.getElementById('knowledge-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = document.getElementById('knowledge-title').value.trim();
    const text = document.getElementById('knowledge-text').value.trim();
    const source = document.getElementById('knowledge-source').value.trim();
    if (!title || !text) return;
    if (status) {
      status.hidden = false;
      status.className = 'notice';
      status.textContent = 'Indexando…';
    }
    try {
      const added = await api('/api/knowledge', {
        method: 'POST',
        body: {
          ...(state.guildId ? { guildId: state.guildId } : {}),
          title,
          text,
          ...(source ? { source } : {}),
        },
      });
      await renderKnowledge(main);
      const fresh = document.getElementById('knowledge-status');
      if (fresh) {
        fresh.hidden = false;
        fresh.textContent = `Guardado: ${added.chunks} fragmento(s).`;
      }
    } catch (error) {
      if (status) {
        status.hidden = false;
        status.className = 'notice error';
        status.textContent = error.message;
      }
    }
  });

  main.querySelectorAll('[data-knowledge-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const id = button.dataset.knowledgeDelete;
      if (!id || !confirm('¿Borrar este documento de la base?')) return;
      try {
        await api(`/api/knowledge/${encodeURIComponent(id)}${serverQuery()}`, { method: 'DELETE' });
        await renderKnowledge(main);
      } catch (error) {
        alert(error.message);
      }
    });
  });
}

async function renderGallery(main) {
  main.innerHTML = '<div class="panel"><div class="empty">Cargando galería…</div></div>';
  let data;
  try {
    data = await api('/api/gallery' + serverQuery({ limit: 120 }));
  } catch (error) {
    main.innerHTML = `<div class="panel"><div class="notice error">${esc(error.message)}</div></div>`;
    return;
  }
  const isOwner = state.user?.role === 'owner';
  const refsSlot = isOwner ? '<div id="image-references-slot"></div>' : '';
  const paintReferences = async () => {
    const slot = document.getElementById('image-references-slot');
    if (slot) await renderImageReferences(slot);
  };
  if (!data.enabled) {
    main.innerHTML = `<div class="panel"><h2>Galería</h2><p class="hint">La generación de dibujos está apagada.</p></div>${refsSlot}`;
    await paintReferences();
    return;
  }
  const items = data.items ?? [];
  if (items.length === 0) {
    main.innerHTML = `<div class="panel"><h2>Galería</h2><div class="empty">Todavía no hay dibujos.</div></div>${refsSlot}`;
    await paintReferences();
    return;
  }
  main.innerHTML = `
    <div class="panel">
      <h2>${items.length} dibujo${items.length === 1 ? '' : 's'}</h2>
      <p class="hint">Cada tarjeta trae el prompt real que se usó. Cópialo para reutilizarlo.</p>
      <div class="filters">
        <input id="gallery-q" type="search" placeholder="Filtrar por texto del prompt…" />
      </div>
      <div class="gallery-grid" id="gallery-grid">
        ${items.map((item) => `
          <figure class="gallery-item" data-image="${esc(item.id)}" data-text="${esc((item.promptUsed || item.prompt || '').toLowerCase())}">
            <img loading="lazy" src="/api/gallery/${encodeURIComponent(item.id)}" alt="${esc(item.prompt)}" />
            <figcaption class="gallery-body">
              <div class="gallery-prompt" title="${esc(item.promptUsed || item.prompt)}">${esc(item.promptUsed || item.prompt)}</div>
              <div class="gallery-foot">
                <span>${esc(fmtTime(item.createdAt))}</span>
                <span class="badge">${esc(item.model ?? '')}</span>
              </div>
              <div class="gallery-actions">
                <button class="btn small ghost" data-copy="${esc(item.id)}">Copiar prompt</button>
                ${state.user?.role === 'owner' || state.user?.role === 'admin' ? `<button class="btn small ghost danger" data-delete="${esc(item.id)}">Borrar</button>` : ''}
                ${item.corrections > 0 ? `<span class="badge">corrección ${item.corrections}</span>` : ''}
              </div>
            </figcaption>
          </figure>`).join('')}
      </div>
    </div>${refsSlot}`;

  const search = document.getElementById('gallery-q');
  if (search) {
    search.addEventListener('input', () => {
      const term = search.value.trim().toLowerCase();
      document.querySelectorAll('#gallery-grid .gallery-item').forEach((node) => {
        const text = node.getAttribute('data-text') ?? '';
        node.style.display = !term || text.includes(term) ? '' : 'none';
      });
    });
  }

  main.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const id = button.getAttribute('data-copy');
      const item = items.find((entry) => entry.id === id);
      const text = item?.promptUsed || item?.prompt || '';
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'Copiado';
        setTimeout(() => { button.textContent = 'Copiar prompt'; }, 1600);
      } catch {
        button.textContent = 'No se pudo copiar';
      }
    });
  });

  main.querySelectorAll('[data-delete]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const id = button.getAttribute('data-delete');
      if (!id || !confirm('¿Borrar este dibujo? Se elimina también el archivo.')) return;
      button.disabled = true;
      try {
        await api(`/api/gallery/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await renderGallery(main);
      } catch (error) {
        button.disabled = false;
        button.textContent = 'No se pudo borrar';
        console.error(error);
      }
    });
  });

  main.querySelectorAll('[data-image]').forEach((node) => {
    node.addEventListener('click', () => {
      const id = node.getAttribute('data-image');
      const src = `/api/gallery/${encodeURIComponent(id)}`;
      const box = document.createElement('div');
      box.className = 'lightbox';
      box.innerHTML = `<button class="close" aria-label="Cerrar">×</button><img src="${src}" alt="Dibujo" />`;
      box.addEventListener('click', (event) => {
        if (event.target === box || event.target.classList.contains('close')) box.remove();
      });
      document.body.appendChild(box);
    });
  });

  await paintReferences();
}

function imageReferencesMarkup(data) {
  const references = Array.isArray(data?.references) ? data.references : [];
  const max = Number(data?.max) > 0 ? Number(data.max) : 8;
  const enabled = data?.enabled !== false;
  const full = references.length >= max;
  const grid = references.length
    ? `<div class="ref-grid">
        ${references.map((reference) => `
          <figure class="ref-card">
            <img loading="lazy" src="/api/image-references/${encodeURIComponent(reference.id)}" alt="Referencia: ${esc(reference.name)}" />
            <figcaption class="ref-body">
              <span class="ref-name" title="${esc(reference.name)}">${esc(reference.name)}</span>
              <span class="hint">${esc(fmtBytes(reference.bytes))}</span>
              <button class="btn small danger" type="button" data-action="image-ref-remove" data-id="${esc(reference.id)}">${icon('trash')} Quitar</button>
            </figcaption>
          </figure>`).join('')}
      </div>`
    : '<div class="empty">Todavía no hay imágenes de referencia.</div>';
  const upload = enabled
    ? `<form class="ref-upload" data-form="image-ref-upload">
        <label class="field"><span>Archivo (PNG, JPEG o WEBP, hasta 8 MB)</span><input type="file" name="file" accept="image/png,image/jpeg,image/webp" required ${full ? 'disabled' : ''} /></label>
        <label class="field"><span>Nombre (opcional)</span><input type="text" name="name" maxlength="120" placeholder="Se toma el nombre del archivo" ${full ? 'disabled' : ''} /></label>
        <div class="ref-upload-actions">
          <button class="btn primary" type="submit" ${full ? 'disabled' : ''}>Subir referencia</button>
          <span class="hint">${full ? 'Has alcanzado el máximo de imágenes. Quita una para subir otra.' : 'Se guarda en este servidor y se usa en los próximos dibujos.'}</span>
        </div>
      </form>`
    : '';
  return `<div class="panel">
      <h2>Imágenes de referencia</h2>
      <p class="hint">Estas imágenes acompañan a cada dibujo para que salga fiel a la apariencia y al estilo que quieres. También se usan como referencia las imágenes que adjuntes en el mensaje donde pides el dibujo.</p>
      <p class="hint">Se envían al proveedor de imágenes elegido en Modelos.</p>
      ${enabled ? '' : `<div class="notice warn">${icon('alert')}<span>La generación de imágenes no está disponible. Actívala en Humanidad → Acciones y configura un proveedor de imágenes en Modelos.</span></div>`}
      <div class="ref-head"><span class="badge">${references.length} de ${max}</span></div>
      ${grid}
      ${upload}
    </div>`;
}

async function renderImageReferences(slot) {
  if (!slot || state.user?.role !== 'owner') return;
  slot.innerHTML = '<div class="panel"><div class="empty">Cargando imágenes de referencia…</div></div>';
  try {
    const data = await api('/api/image-references');
    if (!slot.isConnected) return;
    slot.innerHTML = imageReferencesMarkup(data);
  } catch (error) {
    if (slot.isConnected) {
      slot.innerHTML = `<div class="panel"><h2>Imágenes de referencia</h2><div class="notice error">${esc(error.message)}</div></div>`;
    }
    flash(error.message, 'error');
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer la imagen.'));
    reader.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------- overview

async function renderOverview(main) {
  await ensureServerList();
  const data = await api('/api/overview' + serverQuery());
  state.lastOverview = data;
  if (typeof data.paused === 'boolean' && data.paused !== state.paused) {
    state.paused = data.paused;
    syncPauseControls();
  }
  state.identityName = data.identity?.name ?? state.identityName;
  const latency = data.latency;
  const decisions = data.decisions ?? [];
  const totalDecisions = decisions.reduce((acc, item) => acc + item.value, 0);
  const cost = data.cost ?? {};
  const stats = data.stats ?? {};
  const discord = data.discord ?? {};
  const ai = data.ai ?? {};
  const serverCount = data.filter?.guildId ? 1 : Number(discord.guilds ?? 0);
  const discordBanner = discord.connected
    ? ''
    : `<div class="banner">
        <div class="banner-ico">△️</div>
        <div>
          <strong>Discord no está conectado</strong>
          <span class="hint">El proceso está vivo y el dashboard funciona, pero el gateway rechazó la conexión. La causa habitual es que falta activar <b>MESSAGE CONTENT INTENT</b> en el portal de Discord. Si el intent ya está activo, revisa el token en Conexiones y reinicia el servicio.</span>
          <div class="actions">
            ${canManage() ? '<button class="btn small primary" data-tab="connections">Revisar conexiones</button>' : ''}
            <a class="btn small" href="https://discord.com/developers/applications/${esc(ai.applicationId ?? '')}/bot" target="_blank" rel="noreferrer">Abrir Developer Portal</a>
          </div>
        </div>
      </div>`;
  const scope = data.filter?.guildId
    ? `<div class="notice">
        Mostrando solo <b>${esc(data.filter.guildName ?? serverLabel(data.filter.guildId))}</b>.
        ${data.filter.lastActivity ? `Última actividad: ${fmtTime(data.filter.lastActivity)}.` : 'Sin actividad registrada todavía.'}
        <button class="btn small ghost" data-action="server-clear">Ver todos</button>
      </div>`
    : '';
  let presencePanel = '';
  const targetGuild = state.guildId || (state.guilds ?? []).find((guild) => guild.connected)?.id;
  if (targetGuild) {
    try {
      const presence = await api('/api/presence?guildId=' + encodeURIComponent(targetGuild));
      const people = (presence.members ?? []).map((member) => {
        const bits = [esc(member.name)];
        const status = member.status ? '<span class="badge">' + esc(member.status) + '</span>' : '';
        const custom = member.customStatus ? '<span class="hint">«' + esc(member.customStatus) + '»</span>' : '';
        const activity = (member.activities ?? []).length ? '<span class="hint">' + esc(member.activities.join(' · ')) + '</span>' : '';
        return '<tr><td>' + bits.join('') + '</td><td>' + status + custom + activity + '</td></tr>';
      }).join('');
      const rooms = (presence.voice ?? []).map((room) =>
        '<tr><td>' + esc(room.channelName) + '</td><td>' + room.members.map((member) => esc(member.name)).join(', ') + '</td></tr>',
      ).join('');
      presencePanel = `
        <div class="panel">
          <h2>Presencia</h2>
          <p class="hint">Quién está conectado, qué está haciendo y quién está en voz. Solo se muestra si el bot tiene Presence Intent.</p>
          <div class="grid two">
            <div>
              <h3>Conectados (${Number(presence.online ?? 0)})</h3>
              <table><thead><tr><th>Miembro</th><th>Estado y actividad</th></tr></thead><tbody>
                ${people || '<tr><td colspan="2" class="empty">Sin datos de presencia</td></tr>'}
              </tbody></table>
            </div>
            <div>
              <h3>Canales de voz</h3>
              <table><thead><tr><th>Canal</th><th>Participantes</th></tr></thead><tbody>
                ${rooms || '<tr><td colspan="2" class="empty">Nadie en voz</td></tr>'}
              </tbody></table>
            </div>
          </div>
        </div>`;
    } catch {
      presencePanel = '';
    }
  }
  main.innerHTML = `
    ${discordBanner}
    ${scope}
    <div class="grid cards">
      <div class="card"><div class="label">Salud</div><div class="value">${data.health?.ok ? 'OK' : 'Degradada'}</div><div class="sub">${esc(data.health?.checks?.map((c) => c.name).join(' · ') ?? '')}</div></div>
      <div class="card"><div class="label">Uptime</div><div class="value">${fmtUptime(data.uptimeSeconds)}</div><div class="sub">v${esc(data.version)}</div></div>
      <div class="card"><div class="label">Mensajes</div><div class="value">${Number(stats.messages ?? 0).toLocaleString()}</div><div class="sub">${Number(stats.facts ?? 0)} hechos · ${Number(stats.episodes ?? 0)} resúmenes</div></div>
      <div class="card"><div class="label">Respuestas</div><div class="value">${Number(stats.replies ?? 0)}</div><div class="sub">${Number(stats.chimes ?? 0)} proactivas · ${Number(stats.reactions ?? 0)} reacciones</div></div>
      <div class="card"><div class="label">Coste hoy</div><div class="value">${fmtCents(cost.spentCents)}</div><div class="sub">${Number.isFinite(cost.remainingCents) ? fmtCents(cost.remainingCents) + ' restante' : 'sin límite'}</div></div>
      <div class="card"><div class="label">Latencia p95</div><div class="value">${latency ? Math.round(latency.p95) + ' ms' : '—'}</div><div class="sub">${latency ? latency.count + ' muestras' : 'sin datos'}</div></div>
      <div class="card"><div class="label">Decisiones</div><div class="value">${totalDecisions}</div><div class="sub">desde el arranque</div></div>
      <div class="card"><div class="label">Nombre</div><div class="value">${esc(data.identity?.name ?? state.identityName ?? 'Bot')}</div><div class="sub">${esc(data.identity?.nickname ?? 'sin apodo')}</div></div>
      <div class="card"><div class="label">Discord</div><div class="value">${discord.connected ? 'Online' : 'Offline'}</div><div class="sub">${serverCount} servidor(es) · ${esc(discord.user?.username ?? 'sin sesión')}</div></div>
      <div class="card"><div class="label">Modelo</div><div class="value" style="font-size:18px">${esc((data.primary?.model ?? ai.model) || '—')}</div><div class="sub">${esc((data.primary?.provider ?? ai.provider) || '')}${(data.primary?.apiKeyConfigured ?? ai.apiKeyConfigured) ? ' · key ok' : ' · sin key'}</div></div>
      <div class="card"><div class="label">Voz</div><div class="value">${(data.voice ?? []).length}</div><div class="sub">${(data.voice ?? []).length ? 'canal(es) conectado(s)' : 'en silencio'}</div></div>
    </div>

    ${presencePanel}

    <div class="panel">
      <h2>Salud y conexiones</h2>
      <p class="hint">Estado en vivo del proceso, la IA y Discord. No se muestran tokens ni claves.</p>
      <div class="grid two">
        <div>
          <h3>Checks</h3>
          <table>
            <thead><tr><th>Check</th><th>Estado</th><th>Detalle</th></tr></thead>
            <tbody>
              ${(data.health?.checks ?? []).map((check) => `<tr><td>${esc(check.name)}</td><td><span class="badge ${check.ok ? 'good' : 'bad'}">${check.ok ? 'ok' : 'falla'}</span></td><td>${esc(check.detail ?? '')}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Sin datos</td></tr>'}
            </tbody>
          </table>
        </div>
        <div>
          <h3>IA</h3>
          <table>
            <thead><tr><th>Campo</th><th>Valor</th></tr></thead>
            <tbody>
              <tr><td>Proveedor</td><td>${esc(ai.provider ?? '—')}</td></tr>
              <tr><td>Modelo</td><td class="mono">${esc(ai.model ?? '—')}</td></tr>
              <tr><td>Base URL</td><td class="mono" style="word-break:break-all">${esc(ai.baseUrl ?? '—')}</td></tr>
              <tr><td>API key</td><td><span class="badge ${ai.apiKeyConfigured ? 'good' : 'bad'}">${ai.apiKeyConfigured ? 'configurada' : 'falta'}</span></td></tr>
              <tr><td>Coste por canal</td><td>${(cost.byChannel ?? []).map((row) => `<div class="mono">${esc(row.channelId)}: ${fmtCents(row.costCents)}</div>`).join('') || '—'}</td></tr>
            </tbody>
          </table>
          <h3 style="margin-top:18px">Discord</h3>
          <table>
            <thead><tr><th>Campo</th><th>Valor</th></tr></thead>
            <tbody>
              <tr><td>Estado</td><td><span class="badge ${discord.connected ? 'good' : 'bad'}">${discord.connected ? 'conectado' : 'desconectado'}</span></td></tr>
              <tr><td>Usuario</td><td>${esc(discord.user?.username ?? '—')}</td></tr>
              <tr><td>Servidores</td><td>${Number(discord.guilds ?? 0)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="panel">
      <h2>Decisiones de participación</h2>
      <p class="hint">Contadores acumulados desde el arranque. /metrics expone Prometheus.</p>
      <table>
        <thead><tr><th>Acción</th><th>Servidor</th><th>Policy</th><th>DM</th><th>Total</th></tr></thead>
        <tbody>
          ${decisions.map((item) => `<tr><td>${esc(item.labels.action ?? item.labels.verdict ?? '—')}</td><td>${esc(item.labels.guild === 'dm' ? 'DM' : serverLabel(item.labels.guild))}</td><td>${esc(item.labels.policy)}</td><td>${esc(item.labels.dm)}</td><td>${item.value}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Sin decisiones todavía</td></tr>'}
        </tbody>
      </table>
    </div>`;
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (state.tab === 'overview') void renderOverview(main).catch(() => undefined);
  }, 15000);
}

// --------------------------------------------------------------- insights

const INSIGHTS_RANGES = [7, 14, 30, 90];

function rangeLabel(days) {
  return `${days} día${days === 1 ? '' : 's'}`;
}

function axisDayLabel(day) {
  const value = String(day ?? '');
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}` : value;
}

function chartLegend(specs) {
  return `<div class="chart-legend">${specs.map((spec) => `<span class="chart-legend-item"><span class="legend-swatch ${spec.className}" aria-hidden="true"></span>${esc(spec.label)}</span>`).join('')}</div>`;
}

function chartBars(series, specs) {
  const width = 640;
  const height = 180;
  const top = 12;
  const baseline = 158;
  const usable = baseline - top;
  const groups = Math.max(series.length, 1);
  const groupWidth = width / groups;
  const specCount = Math.max(specs.length, 1);
  const barWidth = Math.max(2, (groupWidth * 0.72) / specCount);
  const max = Math.max(1, ...series.flatMap((row) => specs.map((spec) => Number(row[spec.key] ?? 0))));
  const bars = series.map((row, index) => {
    const groupLeft = index * groupWidth + (groupWidth - barWidth * specCount) / 2;
    return specs.map((spec, specIndex) => {
      const value = Math.max(0, Number(row[spec.key] ?? 0));
      const barHeight = value > 0 ? Math.max(1, (value / max) * usable) : 0;
      const x = groupLeft + specIndex * barWidth;
      const y = baseline - barHeight;
      const title = `${axisDayLabel(row.day)} · ${spec.label}: ${value.toLocaleString()}`;
      return `<rect class="chart-bar ${spec.className}" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${Math.max(1, barWidth - 1.5).toFixed(2)}" height="${barHeight.toFixed(2)}" rx="1.6"><title>${esc(title)}</title></rect>`;
    }).join('');
  }).join('');
  const label = specs.map((spec) => spec.label).join(' y ');
  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${esc(label + ' por día')}">
      <title>${esc(label + ' por día')}</title>
      <line class="chart-axis" x1="0" y1="${baseline}" x2="${width}" y2="${baseline}" vector-effect="non-scaling-stroke" />
      ${bars}
    </svg>`;
}

async function renderInsights(main) {
  await ensureServerList();
  const days = INSIGHTS_RANGES.includes(Number(state.insightsDays)) ? Number(state.insightsDays) : 7;
  state.insightsDays = days;
  const data = await api('/api/insights' + serverQuery({ days }));
  const series = Array.isArray(data.series) ? data.series : [];
  const totals = data.totals ?? {};
  const topChannels = Array.isArray(data.topChannels) ? data.topChannels : [];
  const hasData = series.length > 0;
  const maxChannel = Math.max(1, ...topChannels.map((row) => Number(row.messages ?? 0)));
  const rangeButtons = INSIGHTS_RANGES.map((value) => `<button type="button" class="${value === days ? 'active' : ''}" data-action="insights-range" data-days="${value}" aria-pressed="${value === days}">${rangeLabel(value)}</button>`).join('');
  const messagesSpecs = [
    { key: 'messages', label: 'Mensajes', className: 'chart-primary' },
    { key: 'replies', label: 'Respuestas', className: 'chart-tertiary' },
  ];
  const costSpecs = [{ key: 'costCents', label: 'Coste (¢)', className: 'chart-primary' }];
  main.innerHTML = `
    <div class="panel">
      <div class="system-head">
        <div class="system-head-text">
          <h2>Actividad</h2>
          <p class="hint">Serie diaria de mensajes, respuestas y coste${state.guildId ? ` en <b>${esc(serverLabel(state.guildId))}</b>` : ' en todos los servidores'}. Los gráficos son SVG generados en el navegador.</p>
        </div>
        <div class="segmented insights-range" role="group" aria-label="Rango de días">${rangeButtons}</div>
      </div>
      <div class="grid cards">
        <div class="card"><div class="label">Mensajes</div><div class="value">${Number(totals.messages ?? 0).toLocaleString()}</div><div class="sub">en los últimos ${days} días</div></div>
        <div class="card"><div class="label">Respuestas</div><div class="value">${Number(totals.replies ?? 0).toLocaleString()}</div><div class="sub">intervenciones del bot</div></div>
        <div class="card"><div class="label">Coste</div><div class="value">${fmtCents(totals.costCents)}</div><div class="sub">consumido en el rango</div></div>
      </div>
    </div>
    <div class="panel">
      <h2>Mensajes y respuestas</h2>
      ${hasData ? `${chartLegend(messagesSpecs)}${chartBars(series, messagesSpecs)}
        <div class="chart-axis-labels"><span>${esc(axisDayLabel(series[0]?.day))}</span><span>${esc(axisDayLabel(series[series.length - 1]?.day))}</span></div>
        <details class="chart-details"><summary>Ver datos en tabla</summary>
          <div class="table-scroll"><table>
            <thead><tr><th>Día</th><th>Mensajes</th><th>Respuestas</th></tr></thead>
            <tbody>${series.map((row) => `<tr><td>${esc(row.day ?? '—')}</td><td>${Number(row.messages ?? 0).toLocaleString()}</td><td>${Number(row.replies ?? 0).toLocaleString()}</td></tr>`).join('')}</tbody>
          </table></div>
        </details>` : '<div class="empty">Sin serie diaria en este rango.</div>'}
    </div>
    <div class="panel">
      <h2>Coste por día</h2>
      ${hasData ? `${chartLegend(costSpecs)}${chartBars(series, costSpecs)}
        <div class="chart-axis-labels"><span>${esc(axisDayLabel(series[0]?.day))}</span><span>${esc(axisDayLabel(series[series.length - 1]?.day))}</span></div>
        <details class="chart-details"><summary>Ver datos en tabla</summary>
          <div class="table-scroll"><table>
            <thead><tr><th>Día</th><th>Coste</th></tr></thead>
            <tbody>${series.map((row) => `<tr><td>${esc(row.day ?? '—')}</td><td>${fmtCents(row.costCents)}</td></tr>`).join('')}</tbody>
          </table></div>
        </details>` : '<div class="empty">Sin datos de coste en este rango.</div>'}
    </div>
    <div class="panel">
      <h2>Canales más activos</h2>
      <p class="hint">Ordenados por mensajes observados en el rango seleccionado.</p>
      ${topChannels.length ? `<div class="channel-bars">${topChannels.map((row) => {
        const messages = Number(row.messages ?? 0);
        const name = row.name ?? row.channelId ?? 'Canal';
        return `<div class="channel-row">
          <div class="channel-row-head"><span class="channel-name">${esc(name)}</span><span class="channel-count">${messages.toLocaleString()}</span></div>
          <progress class="channel-bar" max="${maxChannel}" value="${messages}" aria-label="${esc(`${name}: ${messages} mensajes`)}"></progress>
        </div>`;
      }).join('')}</div>` : '<div class="empty">Todavía no hay canales con actividad.</div>'}
    </div>`;
}

// ------------------------------------------------------------------- jobs

const JOB_STATUSES = [
  ['', 'Todas'],
  ['pending', 'Pendientes'],
  ['running', 'En curso'],
  ['done', 'Completadas'],
  ['failed', 'Fallidas'],
  ['cancelled', 'Canceladas'],
];

const JOB_STATUS_LABEL = {
  pending: 'pendiente',
  running: 'en curso',
  done: 'completada',
  failed: 'fallida',
  cancelled: 'cancelada',
};

function jobStatusTone(status) {
  if (status === 'done') return 'good';
  if (status === 'failed') return 'bad';
  if (status === 'pending' || status === 'running') return 'warn';
  return '';
}

async function renderJobs(main) {
  if (!canManage()) {
    main.innerHTML = '<div class="panel"><div class="notice error">Solo admin y owner pueden ver las tareas programadas.</div></div>';
    return;
  }
  const status = JOB_STATUSES.some(([id]) => id === state.jobsStatus) ? state.jobsStatus : '';
  state.jobsStatus = status;
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  params.set('limit', '200');
  const data = await api('/api/jobs?' + params.toString());
  const jobs = Array.isArray(data.jobs) ? data.jobs : [];
  const counts = data.counts ?? {};
  const total = JOB_STATUSES.filter(([id]) => id).reduce((acc, [id]) => acc + Number(counts[id] ?? 0), 0);
  const chips = JOB_STATUSES.map(([id, label]) => {
    const count = id ? Number(counts[id] ?? 0) : total;
    return `<button type="button" class="chip jobs-chip ${id === status ? 'active' : ''}" data-action="jobs-filter" data-status="${id}" aria-pressed="${id === status}">${esc(label)} <b>${count}</b></button>`;
  }).join('');
  const rows = jobs.map((job) => {
    const error = job.lastError ? String(job.lastError) : '';
    const shortError = error.length > 120 ? error.slice(0, 120) + '…' : error;
    const actions = [];
    if (job.status === 'pending' || job.status === 'running') actions.push(`<button class="btn small danger" type="button" data-action="job-cancel" data-id="${esc(job.id)}">Cancelar</button>`);
    if (job.status === 'failed' || job.status === 'cancelled') actions.push(`<button class="btn small" type="button" data-action="job-retry" data-id="${esc(job.id)}">Reintentar</button>`);
    return `<tr>
      <td class="mono">${esc(job.type ?? '—')}</td>
      <td>${esc(job.summary ?? '—')}</td>
      <td>${job.runAt ? fmtTime(job.runAt) : '—'}</td>
      <td><span class="badge ${jobStatusTone(job.status)}">${esc(JOB_STATUS_LABEL[job.status] ?? job.status ?? '—')}</span></td>
      <td>${Number(job.attempts ?? 0)}</td>
      <td>${error ? `<span class="job-error" title="${esc(error)}">${esc(shortError)}</span>` : '<span class="muted">—</span>'}</td>
      <td><div class="actions">${actions.join('') || '<span class="muted">—</span>'}</div></td>
    </tr>`;
  }).join('');
  main.innerHTML = `
    <div class="panel">
      <div class="system-head">
        <div class="system-head-text">
          <h2>Tareas programadas</h2>
          <p class="hint">Trabajos internos (recordatorios, iniciativas, mantenimiento). Cancela pendientes o en curso; un job interrumpido por un reinicio queda fallido para no duplicar mensajes. Reintenta los que fallaron. Las acciones quedan auditadas.</p>
        </div>
        <div class="system-actions">
          <button class="btn small" type="button" data-action="jobs-refresh">${icon('refresh')} Actualizar</button>
        </div>
      </div>
      <div class="jobs-chips" role="group" aria-label="Filtrar tareas por estado">${chips}</div>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Tipo</th><th>Resumen</th><th>Cuándo</th><th>Estado</th><th>Intentos</th><th>Último error</th><th>Acciones</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="7" class="empty">No hay tareas con este filtro.</td></tr>'}</tbody>
        </table>
      </div>
    </div>`;
}

// ---------------------------------------------------------------- privacy

const CONSENT_KINDS = [
  ['memory', 'Memoria', 'Guardar hechos, resúmenes y relaciones sobre esta persona.'],
  ['dm', 'Mensajes directos', 'Permitir conversaciones privadas si además está en la whitelist de DM.'],
  ['proactive', 'Iniciativa', 'Permitir que el bot escriba o proponga temas sin que le hablen primero.'],
];

function consentSwitch(kind, label, enabled, userId) {
  return `<button class="switch" type="button" role="switch" aria-checked="${enabled ? 'true' : 'false'}" aria-label="${esc(label)}" data-action="consent-toggle" data-kind="${kind}" data-id="${esc(userId)}"></button>`;
}

function consentRow(kind, label, help, enabled, userId) {
  return `<div class="switch-row">
      <div class="switch-text"><strong>${esc(label)}</strong><span>${esc(help)}</span></div>
      ${consentSwitch(kind, label, enabled, userId)}
    </div>`;
}

async function renderPrivacy(main) {
  if (!canManage()) {
    main.innerHTML = '<div class="panel"><div class="notice error">Solo admin y owner pueden gestionar la privacidad de las personas.</div></div>';
    return;
  }
  await ensureServerList();
  const usersData = await api('/api/memory/users' + serverQuery());
  const users = Array.isArray(usersData.users) ? usersData.users : [];
  const selected = users.find((user) => user.id === state.privacyUserId) ?? users[0] ?? null;
  state.privacyUserId = selected?.id ?? '';
  let detail = null;
  if (selected) {
    detail = await api('/api/privacy/users/' + encodeURIComponent(selected.id) + serverQuery()).catch(() => null);
  }
  const isOwner = state.user?.role === 'owner';
  const query = state.privacyQuery.trim().toLowerCase();
  const list = users.map((user) => {
    const name = user.displayName || user.username || user.id;
    const text = `${name} ${user.username ?? ''} ${user.id}`.toLowerCase();
    const active = user.id === selected?.id;
    return `<button type="button" class="privacy-item ${active ? 'active' : ''}" data-action="privacy-select" data-id="${esc(user.id)}" data-text="${esc(text)}" ${query && !text.includes(query) ? 'hidden' : ''}>
      <span class="privacy-item-name">${esc(name)}</span>
      <span class="privacy-item-id mono">${esc(user.id)}</span>
    </button>`;
  }).join('');
  const consent = detail?.consent ?? {};
  const counts = detail?.counts ?? {};
  const displayName = detail?.displayName || selected?.displayName || detail?.username || selected?.username || selected?.id || 'Persona';
  main.innerHTML = `
    <div class="panel">
      <h2>Privacidad por persona</h2>
      <p class="hint">Consulta y ajusta el consentimiento de memoria, mensajes directos e iniciativa. Cada cambio queda auditado. Mostrando ${state.guildId ? `<b>${esc(serverLabel(state.guildId))}</b>` : 'todos los servidores'}. ${isOwner ? 'Como owner también puedes exportar o borrar todos sus datos.' : 'Solo el owner puede exportar o borrar datos personales.'}</p>
      <div class="privacy-layout">
        <div class="privacy-list-col">
          <label class="field"><span>Buscar persona</span><input id="privacy-search" type="search" placeholder="Nombre o ID…" value="${esc(state.privacyQuery)}" autocomplete="off" /></label>
          <div class="privacy-list" id="privacy-list">${list || `<div class="empty">Sin personas registradas${state.guildId ? ' en este servidor' : ''}.</div>`}</div>
        </div>
        <div class="privacy-detail">
          ${selected ? `
            <div class="privacy-detail-head">
              <div>
                <h3>${esc(displayName)}</h3>
                <div class="privacy-meta"><span class="chip mono">${esc(selected.id)}</span><span class="chip">${esc(detail?.username ?? selected.username ?? '—')}</span></div>
              </div>
            </div>
            ${detail ? '' : '<div class="notice error">No se pudo cargar el detalle de esta persona.</div>'}
            <div class="grid cards privacy-cards">
              <div class="card"><div class="label">Mensajes</div><div class="value">${Number(counts.messages ?? 0).toLocaleString()}</div><div class="sub">guardados</div></div>
              <div class="card"><div class="label">Hechos</div><div class="value">${Number(counts.facts ?? 0).toLocaleString()}</div><div class="sub">en memoria</div></div>
              <div class="card"><div class="label">Compromisos</div><div class="value">${Number(counts.commitments ?? 0).toLocaleString()}</div><div class="sub">pendientes o cumplidos</div></div>
            </div>
            <p class="hint privacy-lastseen">Última actividad: ${detail?.lastSeen ? fmtTime(detail.lastSeen) : '—'}</p>
            <div class="consent-switches">
              ${CONSENT_KINDS.map(([kind, label, help]) => consentRow(kind, label, help, Boolean(consent?.[kind]), selected.id)).join('')}
            </div>
            ${isOwner ? `<div class="actions privacy-actions">
              <a class="btn small" href="/api/privacy/users/${encodeURIComponent(selected.id)}/export" download>${icon('download')} Exportar datos</a>
              <button class="btn small danger" type="button" data-action="user-memory-delete" data-id="${esc(selected.id)}">${icon('trash')} Borrar todos sus datos</button>
            </div>` : '<p class="hint">La exportación y el borrado total están reservados al owner.</p>'}
          ` : '<div class="empty">Elige una persona para ver su consentimiento y sus datos.</div>'}
        </div>
      </div>
    </div>`;
  const search = document.getElementById('privacy-search');
  if (search) {
    search.addEventListener('input', () => {
      state.privacyQuery = search.value;
      const term = search.value.trim().toLowerCase();
      document.querySelectorAll('#privacy-list .privacy-item').forEach((node) => {
        node.hidden = Boolean(term) && !(node.dataset.text ?? '').includes(term);
      });
    });
  }
}

// ---------------------------------------------------------------- servers

async function renderServers(main) {
  const data = await api('/api/servers');
  const guilds = data.guilds ?? [];
  state.guilds = guilds;
  state.guildsLoaded = true;
  if (state.guildId && !guilds.some((guild) => guild.id === state.guildId)) state.guildId = '';
  const picker = document.getElementById('server-filter');
  if (picker) picker.innerHTML = serverOptions();
  const totals = data.totals ?? {};
  const canManage = state.user?.role === 'admin' || state.user?.role === 'owner';
  const cards = guilds.map((guild) => {
    const stats = guild.stats ?? {};
    const initial = String(guild.name ?? '?').slice(0, 1).toUpperCase();
    const access = guild.allowed === true;
    return `
      <div class="card server-card">
        <div class="server-head">
          ${guild.icon ? `<img class="server-avatar" src="${esc(guild.icon)}" alt="" />` : `<span class="server-avatar fallback">${esc(initial)}</span>`}
          <div class="server-title">
            <strong>${esc(guild.name ?? guild.id)}</strong>
            <span class="mono">${esc(guild.id)}</span>
          </div>
          <span class="badge ${guild.connected ? 'good' : 'warn'}">${guild.connected ? 'conectado' : 'desconectado'}</span>
        </div>
        <div class="server-badges">
          <span class="badge ${access ? 'good' : 'bad'}">${data.policy === 'all' ? 'acceso abierto' : access ? 'en whitelist' : 'sin acceso'}</span>
          ${guild.memberCount !== null && guild.memberCount !== undefined ? `<span class="badge">${Number(guild.memberCount).toLocaleString()} miembros</span>` : ''}
        </div>
        <div class="server-stats">
          <div><span>Canales</span><b>${Number(stats.channels ?? 0)}</b></div>
          <div><span>Mensajes</span><b>${Number(stats.messages ?? 0).toLocaleString()}</b></div>
          <div><span>Personas</span><b>${Number(stats.users ?? 0)}</b></div>
          <div><span>Respuestas</span><b>${Number(stats.replies ?? 0)}</b></div>
          <div><span>Hechos</span><b>${Number(stats.facts ?? 0)}</b></div>
          <div><span>Coste hoy</span><b>${fmtCents(stats.costTodayCents ?? 0)}</b></div>
        </div>
        <div class="server-last">${guild.lastActivity ? `Última actividad: ${fmtTime(guild.lastActivity)}` : 'Sin actividad registrada'}</div>
        <div class="actions">
          <button class="btn small primary" data-action="server-view" data-id="${esc(guild.id)}" data-target="overview">Resumen</button>
          <button class="btn small" data-action="server-view" data-id="${esc(guild.id)}" data-target="channels">Canales</button>
          <button class="btn small" data-action="server-view" data-id="${esc(guild.id)}" data-target="memory">Memoria</button>
          ${canManage && data.policy === 'whitelist' ? `<button class="btn small ${access ? 'danger' : ''}" data-action="${access ? 'server-disallow' : 'server-allow'}" data-id="${esc(guild.id)}">${access ? 'Quitar acceso' : 'Permitir'}</button>` : ''}
        </div>
      </div>`;
  }).join('');
  main.innerHTML = `
    <div class="panel">
      <h2>Servidores conocidos</h2>
      <p class="hint">Cada tarjeta resume la actividad de un servidor conectado, histórico o en whitelist. Usa el selector superior o los botones para filtrar el resto del panel. Política actual: <b>${data.policy === 'all' ? 'todos los servidores' : 'solo whitelist'}</b>.</p>
      <div class="grid cards">
        <div class="card"><div class="label">Servidores</div><div class="value">${guilds.length}</div><div class="sub">${guilds.filter((guild) => guild.connected).length} conectados</div></div>
        <div class="card"><div class="label">Mensajes</div><div class="value">${Number(totals.messages ?? 0).toLocaleString()}</div><div class="sub">en todos los servidores</div></div>
        <div class="card"><div class="label">Personas</div><div class="value">${Number(totals.users ?? 0).toLocaleString()}</div><div class="sub">vistas por el bot</div></div>
        <div class="card"><div class="label">Coste hoy</div><div class="value">${fmtCents(totals.costTodayCents ?? 0)}</div><div class="sub">global</div></div>
      </div>
    </div>
    <div class="panel">
      <h2>Actividad por servidor</h2>
      <div class="grid servers">${cards || '<div class="empty">El bot todavía no está en ningún servidor.</div>'}</div>
    </div>`;
}

// ------------------------------------------------------------------ models

async function getProviderModels(providerId) {
  if (!providerId) return [];
  if (Object.prototype.hasOwnProperty.call(state.providerModels, providerId)) {
    return state.providerModels[providerId];
  }
  if (state.providerModelsPending[providerId]) return state.providerModelsPending[providerId];
  const pending = api(`/api/providers/${encodeURIComponent(providerId)}/models`)
    .then((data) => {
      const list = Array.isArray(data?.models) ? data.models : [];
      state.providerModels[providerId] = list;
      return list;
    })
    .finally(() => {
      delete state.providerModelsPending[providerId];
    });
  state.providerModelsPending[providerId] = pending;
  return pending;
}

function roleModelOptions(taskId, providerId, models, selected) {
  const wantsImage = taskId === 'image';
  const list = (Array.isArray(models) ? models : []).filter((model) => (
    wantsImage ? model.kind === 'image' : model.kind !== 'image'
  ));
  const chosen = String(selected ?? '');
  const hasChosen = list.some((model) => model.id === chosen);
  const placeholder = providerId
    ? '<option value="">Elige un modelo…</option>'
    : '<option value="">Hereda la conexión principal</option>';
  const extra = chosen && providerId && !hasChosen
    ? `<option value="${esc(chosen)}" selected>${esc(chosen)}</option>`
    : '';
  const options = list.map((model) => {
    const suffix = taskId === 'vision' && model.vision === false ? ' (sin visión)' : '';
    return `<option value="${esc(model.id)}" ${model.id === chosen ? 'selected' : ''}>${esc(model.name ?? model.id)}${suffix}</option>`;
  }).join('');
  return placeholder + extra + options;
}

// ------------------------------------------------------- catálogo Replicate
// Replicate no usa el formato OpenAI: su catálogo llega con `models`, `best`,
// `recommended` y `source` propios. Todo campo puede faltar, así que cada
// lectura es defensiva y todo texto del servidor pasa por `esc()`.

const REPLICATE_PROVIDER_ID = 'replicate';
const REPLICATE_CACHE_MAX = 10;
const REPLICATE_SEARCH_DEBOUNCE_MS = 400;

function fmtCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '';
  return new Intl.NumberFormat('es').format(n);
}

function replicateQueryKey(query) {
  return String(query ?? '').trim();
}

function replicateCacheGet(key) {
  if (!Object.prototype.hasOwnProperty.call(state.replicateModels, key)) return null;
  return state.replicateModels[key];
}

function replicateCacheSet(key, value) {
  state.replicateModels[key] = value;
  const keys = Object.keys(state.replicateModels);
  while (keys.length > REPLICATE_CACHE_MAX) {
    delete state.replicateModels[keys.shift()];
  }
}

/** Invalida el catálogo cuando cambia la conexión de Replicate. */
function resetReplicateCache() {
  state.replicateModels = {};
  state.replicateLast = {};
  state.replicateSeq = {};
  state.replicateNeedsConnection = false;
  delete state.providerModels[REPLICATE_PROVIDER_ID];
}

function replicateModelList(models) {
  return (Array.isArray(models) ? models : [])
    .filter((model) => model && typeof model === 'object' && typeof model.id === 'string' && model.id.trim().length > 0);
}

function replicateModelTitle(model) {
  if (!model || typeof model !== 'object') return '';
  const parts = [];
  if (typeof model.description === 'string' && model.description.trim()) {
    parts.push(model.description.trim());
  }
  const runs = Number(model.runCount);
  if (Number.isFinite(runs) && runs > 0) parts.push(`${fmtCount(runs)} ejecuciones`);
  return parts.join(' · ');
}

function replicateModelOptions(models, selected) {
  const list = replicateModelList(models);
  const chosen = String(selected ?? '');
  const hasChosen = list.some((model) => model.id === chosen);
  const placeholder = '<option value="">Elige un modelo…</option>';
  const extra = chosen && !hasChosen ? `<option value="${esc(chosen)}" selected>${esc(chosen)}</option>` : '';
  const options = list.map((model) => {
    const name = typeof model.name === 'string' && model.name.trim() ? model.name.trim() : model.id;
    const prefix = model.recommended ? 'Recomendado · ' : '';
    const title = replicateModelTitle(model);
    return `<option value="${esc(model.id)}"${title ? ` title="${esc(title)}"` : ''} ${model.id === chosen ? 'selected' : ''}>${esc(prefix + name + ' (' + model.id + ')')}</option>`;
  }).join('');
  return placeholder + extra + options;
}

function replicateToolsMarkup(taskId) {
  return `
    <div class="replicate-tools" data-replicate-tools="${esc(taskId)}">
      <div class="replicate-search">
        <input data-replicate-query="${esc(taskId)}" type="search" placeholder="Buscar modelos en Replicate…" aria-label="Buscar modelos en Replicate" autocomplete="off" spellcheck="false" maxlength="80" />
        <button class="btn small" type="button" data-action="replicate-search" data-replicate-task="${esc(taskId)}">Buscar</button>
        <button class="btn small" type="button" data-action="replicate-refresh" data-replicate-task="${esc(taskId)}" aria-label="Actualizar catálogo de Replicate" title="Actualizar catálogo">${icon('refresh')}</button>
      </div>
      <p class="hint replicate-status" data-replicate-status="${esc(taskId)}" role="status" aria-live="polite"></p>
      <div class="replicate-best" data-replicate-best="${esc(taskId)}"></div>
    </div>`;
}

function replicateStatusText(data) {
  const models = replicateModelList(data?.models);
  const source = typeof data?.source === 'string' ? data.source : '';
  const origin = source === 'live'
    ? 'catálogo en vivo'
    : source === 'catalog'
      ? 'catálogo local (sin conexión)'
      : 'catálogo local';
  const count = `${models.length} ${models.length === 1 ? 'modelo' : 'modelos'} · ${origin}`;
  const error = typeof data?.error === 'string' && data.error.trim() ? data.error.trim() : '';
  const pieces = [count];
  if (error) pieces.push(error);
  if (data?.requiresConnection === true) {
    pieces.push('Conecta Replicate con tu API key para consultar todos los modelos.');
  }
  return {
    text: pieces.join(' · '),
    tone: error || data?.requiresConnection === true ? 'warn' : '',
  };
}

function replicateBestMarkup(taskId, data, current) {
  const best = typeof data?.best === 'string' && data.best.trim() ? data.best.trim() : '';
  if (!best) return '';
  const recommended = Array.isArray(data?.recommended)
    ? data.recommended.find((entry) => entry && typeof entry === 'object' && entry.id === best)
    : null;
  const label = recommended && typeof recommended.label === 'string' && recommended.label.trim()
    ? recommended.label.trim()
    : 'Mejor opción';
  if (current === best) {
    return `<span class="badge good">Recomendado seleccionado · ${esc(label)}</span>`;
  }
  return `<button class="btn small" type="button" data-action="replicate-best" data-replicate-task="${esc(taskId)}" data-model="${esc(best)}">Usar el recomendado</button>
    <span class="hint">${esc(label)} · <span class="mono">${esc(best)}</span></span>`;
}

function setReplicateStatus(taskId, message, tone = '') {
  const node = document.querySelector(`[data-replicate-status="${taskId}"]`);
  if (!node) return;
  node.textContent = message;
  if (tone) node.dataset.tone = tone;
  else delete node.dataset.tone;
}

function refreshReplicateBest(taskId) {
  const node = document.querySelector(`[data-replicate-best="${taskId}"]`);
  if (!node) return;
  const card = node.closest('[data-role-card]');
  const current = card?.querySelector(`[data-role-model="${taskId}"]`)?.value ?? '';
  node.innerHTML = replicateBestMarkup(taskId, state.replicateLast[taskId], current);
}

function applyReplicateData(taskId, data, { preserveSelection = true } = {}) {
  const card = document.querySelector(`[data-role-card="${taskId}"]`);
  if (!card) return;
  const select = card.querySelector(`[data-role-model="${taskId}"]`);
  const models = replicateModelList(data?.models);
  state.replicateLast[taskId] = data;
  state.replicateNeedsConnection = data?.requiresConnection === true;
  if (models.length) state.providerModels[REPLICATE_PROVIDER_ID] = models;
  if (select) {
    const current = preserveSelection
      ? (select.value || state.providerRoles[taskId]?.model || '')
      : '';
    select.disabled = false;
    select.dataset.provider = REPLICATE_PROVIDER_ID;
    select.innerHTML = replicateModelOptions(models, current);
    if (current) select.value = current;
  }
  refreshReplicateBest(taskId);
  const summary = replicateStatusText(data);
  setReplicateStatus(taskId, summary.text, summary.tone);
}

async function fetchReplicateModels(query, { refresh = false } = {}) {
  const key = replicateQueryKey(query);
  if (!refresh) {
    const cached = replicateCacheGet(key);
    if (cached) return cached;
  }
  const params = new URLSearchParams();
  if (key) params.set('query', key);
  if (refresh) params.set('refresh', '1');
  const suffix = params.toString();
  const data = await api(`/api/providers/${encodeURIComponent(REPLICATE_PROVIDER_ID)}/models${suffix ? `?${suffix}` : ''}`);
  const payload = data && typeof data === 'object' ? data : {};
  replicateCacheSet(key, payload);
  return payload;
}

function replicateToolsFor(taskId) {
  return document.querySelector(`[data-replicate-tools="${taskId}"]`);
}

function ensureReplicateTools(taskId) {
  const card = document.querySelector(`[data-role-card="${taskId}"]`);
  if (!card) return null;
  const providerId = card.querySelector(`[data-role-provider="${taskId}"]`)?.value ?? '';
  let tools = replicateToolsFor(taskId);
  if (providerId !== REPLICATE_PROVIDER_ID) {
    tools?.remove();
    return null;
  }
  if (tools) return tools;
  const fields = card.querySelector('.role-fields');
  if (!fields) return null;
  fields.insertAdjacentHTML('afterend', replicateToolsMarkup(taskId));
  tools = replicateToolsFor(taskId);
  bindReplicateTools(taskId);
  return tools;
}

function bindReplicateTools(taskId) {
  const tools = replicateToolsFor(taskId);
  if (!tools) return;
  const input = tools.querySelector(`[data-replicate-query="${taskId}"]`);
  if (input && input.dataset.bound !== '1') {
    input.dataset.bound = '1';
    let timer = null;
    const trigger = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      void runReplicateQuery(taskId, input.value);
    };
    input.addEventListener('input', () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(trigger, REPLICATE_SEARCH_DEBOUNCE_MS);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      trigger();
    });
  }
  const select = tools.closest('[data-role-card]')?.querySelector(`[data-role-model="${taskId}"]`);
  if (select && select.dataset.replicateBound !== '1') {
    select.dataset.replicateBound = '1';
    select.addEventListener('change', () => refreshReplicateBest(taskId));
  }
}

async function runReplicateQuery(taskId, rawQuery, { refresh = false } = {}) {
  if (!ensureReplicateTools(taskId)) return;
  const query = replicateQueryKey(rawQuery);
  if (state.replicateNeedsConnection && !refresh) {
    setReplicateStatus(
      taskId,
      'Conecta Replicate con tu API key para consultar todos los modelos.',
      'warn',
    );
    return;
  }
  const seq = (state.replicateSeq[taskId] ?? 0) + 1;
  state.replicateSeq[taskId] = seq;
  if (!refresh) {
    const cached = replicateCacheGet(query);
    if (cached) {
      applyReplicateData(taskId, cached);
      return;
    }
  }
  setReplicateStatus(taskId, query ? `Buscando «${query}»…` : 'Cargando catálogo…');
  try {
    const data = await fetchReplicateModels(query, { refresh });
    if (state.replicateSeq[taskId] !== seq) return;
    if (!ensureReplicateTools(taskId)) return;
    applyReplicateData(taskId, data);
  } catch (error) {
    if (state.replicateSeq[taskId] !== seq) return;
    if (!ensureReplicateTools(taskId)) return;
    const detail = error?.message ? `: ${error.message}` : '';
    setReplicateStatus(taskId, `No se pudieron cargar los modelos${detail}`, 'warn');
  }
}

async function activateReplicateTask(taskId, { preserveSelection = true } = {}) {
  if (!ensureReplicateTools(taskId)) return;
  bindReplicateTools(taskId);
  const cached = replicateCacheGet('');
  if (cached) {
    applyReplicateData(taskId, cached, { preserveSelection });
    return;
  }
  if (state.replicateNeedsConnection) {
    setReplicateStatus(taskId, 'Conecta Replicate con tu API key para consultar todos los modelos.', 'warn');
    return;
  }
  await runReplicateQuery(taskId, '', {});
}

function roleModelSelectMarkup(taskId, label, providerId, model) {
  const cached = providerId ? state.providerModels[providerId] : null;
  const replicateBase = providerId === REPLICATE_PROVIDER_ID ? replicateCacheGet('') : null;
  let options;
  if (!providerId) {
    options = '<option value="">Hereda la conexión principal</option>';
  } else if (replicateBase) {
    options = replicateModelOptions(replicateBase.models, model);
  } else if (Array.isArray(cached)) {
    options = roleModelOptions(taskId, providerId, cached, model);
  } else if (model) {
    options = `<option value="${esc(model)}" selected>${esc(model)}</option><option value="">Cargando modelos…</option>`;
  } else {
    options = '<option value="">Cargando modelos…</option>';
  }
  return `<select data-role-model="${taskId}" data-provider="${esc(providerId)}" ${providerId ? '' : 'disabled'} aria-label="Modelo para ${esc(label)}">${options}</select>`;
}

async function loadRoleProviderModels(taskId, providerId) {
  const select = document.querySelector(`[data-role-model="${taskId}"]`);
  if (!select) return;
  select.dataset.provider = providerId;
  if (!providerId) {
    select.disabled = true;
    select.innerHTML = '<option value="">Hereda la conexión principal</option>';
    ensureReplicateTools(taskId);
    return;
  }
  select.disabled = false;
  if (providerId === REPLICATE_PROVIDER_ID) {
    select.innerHTML = '<option value="">Cargando modelos…</option>';
    await activateReplicateTask(taskId, { preserveSelection: false });
    return;
  }
  ensureReplicateTools(taskId);
  const cached = state.providerModels[providerId];
  if (Array.isArray(cached)) {
    select.innerHTML = roleModelOptions(taskId, providerId, cached, '');
    return;
  }
  select.innerHTML = '<option value="">Cargando modelos…</option>';
  try {
    const list = await getProviderModels(providerId);
    if (select.dataset.provider !== providerId) return;
    select.innerHTML = roleModelOptions(taskId, providerId, list, '');
  } catch {
    if (select.dataset.provider !== providerId) return;
    select.innerHTML = '<option value="">No se pudieron cargar los modelos</option>';
  }
}

function setCopilotStatus(message, tone = '') {
  const node = document.querySelector('[data-copilot-status]');
  if (!node) return;
  node.textContent = message;
  if (tone) node.dataset.tone = tone;
  else delete node.dataset.tone;
}

function scheduleCopilotPolling() {
  stopCopilotPolling();
  const flow = state.copilotFlow;
  if (!flow || state.tab !== 'models') return;
  const parsed = Number(flow.interval ?? 5);
  const seconds = Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
  state.copilotTimer = setTimeout(() => {
    void pollCopilotFlow();
  }, seconds * 1000);
}

async function pollCopilotFlow() {
  state.copilotTimer = null;
  const flow = state.copilotFlow;
  if (!flow || state.tab !== 'models') return;
  const remaining = Number(flow.deadline ?? 0) - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) {
    stopCopilotPolling(true);
    setCopilotStatus('El código caducó. Vuelve a conectar con GitHub.', 'error');
    return;
  }
  try {
    const data = await api('/api/providers/copilot/device/poll', {
      method: 'POST',
      body: { flowId: flow.flowId },
    });
    const status = data?.status ?? 'pending';
    if (status === 'ok') {
      stopCopilotPolling(true);
      flash(`GitHub Copilot conectado${data.login ? ` como @${data.login}` : ''}.`);
      await loadTab();
      return;
    }
    if (status === 'expired' || status === 'denied') {
      stopCopilotPolling(true);
      setCopilotStatus(
        status === 'expired' ? 'El código caducó. Vuelve a intentarlo.' : 'GitHub denegó la autorización.',
        'error',
      );
      return;
    }
    if (status === 'slow_down') {
      const current = Number(flow.interval ?? 5);
      flow.interval = (Number.isFinite(current) && current > 0 ? current : 5) + 5;
      setCopilotStatus('GitHub pidió esperar un poco más…');
    } else {
      setCopilotStatus('Esperando autorización…');
    }
  } catch (error) {
    if (error?.status === 404) {
      stopCopilotPolling(true);
      setCopilotStatus('Función no disponible en este servidor.', 'error');
      return;
    }
    setCopilotStatus(error?.message || 'No se pudo comprobar la autorización.', 'error');
  }
  scheduleCopilotPolling();
}

async function renderModels(main) {
  if (!canManage()) {
    main.innerHTML = `<div class="panel"><h2>Modelos</h2><div class="notice warn">${icon('alert')}<span>Esta sección solo está disponible para administradores.</span></div></div>`;
    return;
  }

  let data = null;
  let unavailable = false;
  try {
    data = await api('/api/providers');
  } catch (error) {
    if (error?.status === 404) unavailable = true;
    else throw error;
  }

  if (unavailable) {
    main.innerHTML = `
      <div class="panel">
        <h2>Modelos</h2>
        <div class="notice warn">${icon('alert')}<span>Función no disponible en este servidor</span></div>
        <p class="hint">Esta versión del panel todavía no incluye la gestión de proveedores por tarea.</p>
      </div>`;
    return;
  }

  const providers = (Array.isArray(data?.providers) ? data.providers : [])
    .filter((provider) => provider && typeof provider === 'object');
  const roles = data?.roles ?? {};
  const copilot = data?.copilot ?? {};
  const isOwner = state.user?.role === 'owner';
  const providerName = (id) => providers.find((provider) => provider.id === id)?.name ?? id;

  state.providers = providers;
  state.providerRoles = {};
  for (const [taskId] of MODEL_TASKS) {
    const role = roles[taskId] ?? {};
    state.providerRoles[taskId] = { provider: role.provider ?? '', model: role.model ?? '' };
  }

  const deviceProvider = providers.find((provider) => provider.auth === 'device') ?? null;
  state.copilotProviderId = deviceProvider?.id ?? '';
  const copilotConnected = copilot.connected === true || deviceProvider?.connected === true;
  const copilotLogin = copilot.login ?? deviceProvider?.login ?? '';
  // Copilot (auth por dispositivo) tiene su propia tarjeta, pero también se
  // puede asignar a una tarea como cualquier proveedor conectado.
  const connectedProviders = providers.filter((provider) => provider.connected === true);
  const regularProviders = providers
    .filter((provider) => provider.auth !== 'device')
    .sort((a, b) => (
      Number(b.connected === true) - Number(a.connected === true)
      || String(a.name ?? a.id).localeCompare(String(b.name ?? b.id), 'es')
    ));

  const roleProviderOptions = (taskId, selectedId) => {
    const list = taskId === 'image'
      ? connectedProviders.filter((provider) => Array.isArray(provider.kinds) && provider.kinds.includes('image'))
      : connectedProviders;
    const options = ['<option value="">Heredar de la conexión principal</option>'];
    for (const provider of list) {
      options.push(`<option value="${esc(provider.id)}" ${provider.id === selectedId ? 'selected' : ''}>${esc(provider.name ?? provider.id)}</option>`);
    }
    if (selectedId && !list.some((provider) => provider.id === selectedId)) {
      options.push(`<option value="${esc(selectedId)}" selected>${esc(providerName(selectedId))} (no disponible)</option>`);
    }
    return options.join('');
  };

  const roleCards = MODEL_TASKS.map(([taskId, label, description]) => {
    const role = state.providerRoles[taskId];
    const badge = role.provider ? (role.model || 'Sin modelo') : 'Hereda';
    return `
      <div class="card role-card" data-role-card="${taskId}">
        <div class="role-head">
          <h3>${esc(label)}</h3>
          <span class="badge ${role.provider ? 'good' : ''}" data-role-badge="${taskId}">${esc(badge)}</span>
        </div>
        <p class="role-desc">${esc(description)}</p>
        <div class="role-fields">
          <label class="field"><span>Proveedor</span>
            <select data-role-provider="${taskId}" aria-label="Proveedor para ${esc(label)}">${roleProviderOptions(taskId, role.provider)}</select>
          </label>
          <label class="field"><span>Modelo</span>
            ${roleModelSelectMarkup(taskId, label, role.provider, role.model)}
          </label>
          <label class="field"><span>Otro modelo (ID exacto)</span>
            <input data-role-custom="${taskId}" type="text" autocomplete="off" spellcheck="false" placeholder="Opcional: escribe el ID exacto" />
          </label>
        </div>
        ${role.provider === REPLICATE_PROVIDER_ID ? replicateToolsMarkup(taskId) : ''}
        <div class="role-foot">
          <button class="btn small" type="button" data-action="role-test" data-role="${taskId}">Probar</button>
          <span class="role-result" data-role-result="${taskId}" role="status" aria-live="polite"></span>
        </div>
      </div>`;
  }).join('');

  const providerCards = regularProviders.map((provider) => {
    const kinds = Array.isArray(provider.kinds) ? provider.kinds : [];
    const baseUrl = provider.baseUrl ?? '';
    const defaultBaseUrl = provider.defaultBaseUrl ?? '';
    const hasKey = provider.hasKey === true;
    const connected = provider.connected === true;
    const isLocal = /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/i.test(String(baseUrl || defaultBaseUrl))
      || ['ollama', 'lmstudio', 'local'].includes(provider.id);
    const search = [
      provider.name,
      provider.id,
      provider.api,
      ...kinds,
      baseUrl,
      defaultBaseUrl,
    ].filter(Boolean).join(' ').toLowerCase();
    const keyField = provider.auth === 'none'
      ? '<p class="field-hint">Este proveedor no requiere API key.</p>'
      : `<label class="field"><span>API key</span>
          <input name="apiKey" type="password" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="${hasKey ? 'Guardada — escribe para reemplazar' : 'Pega la API key'}" />
        </label>`;
    return `
      <article class="card provider-card" data-provider-card="${esc(provider.id)}" data-search="${esc(search)}">
        <div class="provider-head">
          <div class="provider-title">
            <h3>${esc(provider.name ?? provider.id)}</h3>
            <span class="model-meta mono">${esc(provider.id)}</span>
          </div>
          <div class="provider-badges">
            <span class="badge ${connected ? 'good' : 'warn'}">${connected ? 'Conectado' : 'Sin conectar'}</span>
            ${isLocal ? '<span class="badge">Local</span>' : ''}
            ${kinds.includes('image') ? '<span class="badge">Imágenes</span>' : ''}
          </div>
        </div>
        ${provider.notes ? `<p class="provider-note">${esc(provider.notes)}</p>` : ''}
        <details class="provider-details">
          <summary>Configurar</summary>
          <form class="stack provider-form" data-form="provider-save" data-provider-id="${esc(provider.id)}">
            <label class="field"><span>URL base</span>
              <input name="baseUrl" type="text" value="${esc(baseUrl)}" placeholder="${esc(defaultBaseUrl)}" autocomplete="off" spellcheck="false" />
            </label>
            ${keyField}
            <div class="provider-actions">
              <button class="btn small primary" type="submit">Guardar</button>
              <button class="btn small" type="button" data-action="provider-test" data-id="${esc(provider.id)}">Probar</button>
              ${connected ? `<button class="btn small danger" type="button" data-action="provider-disconnect" data-id="${esc(provider.id)}">Desconectar</button>` : ''}
              ${provider.docsUrl ? `<a class="btn small ghost provider-link" href="${esc(provider.docsUrl)}" target="_blank" rel="noopener noreferrer">Conseguir clave</a>` : ''}
            </div>
            <span class="provider-result" data-provider-result="${esc(provider.id)}" role="status" aria-live="polite"></span>
          </form>
        </details>
      </article>`;
  }).join('');

  const flow = state.copilotFlow;
  const flowActive = Boolean(flow && Number(flow.deadline ?? 0) > Date.now());
  if (flow && !flowActive) state.copilotFlow = null;

  const copilotBody = copilotConnected
    ? `<div class="row">
        <span class="badge good">Conectado como @${esc(copilotLogin || 'usuario')}</span>
        ${isOwner
          ? '<button class="btn small danger" type="button" data-action="copilot-disconnect">Desconectar</button>'
          : '<span class="hint">Solo el owner puede desconectar esta cuenta.</span>'}
      </div>`
    : isOwner
      ? `<div class="row">
          <button class="btn primary" type="button" data-action="copilot-connect">Conectar con GitHub</button>
        </div>
        <div class="copilot-flow" data-copilot-flow ${flowActive ? '' : 'hidden'}>
          <p class="hint">Abre la página de verificación e introduce este código:</p>
          <div class="copilot-code-row">
            <code class="copilot-code" data-copilot-code>${esc(flowActive ? flow.userCode : '')}</code>
            <button class="btn small" type="button" data-action="copilot-copy" data-code="${esc(flowActive ? flow.userCode : '')}">Copiar</button>
          </div>
          <p class="copilot-help">Cuando termines, esta página se actualizará sola.${flowActive && flow.verificationUri ? ` <a href="${esc(flow.verificationUri)}" target="_blank" rel="noopener noreferrer">Abrir verificación de GitHub</a>` : ''}</p>
          <p class="copilot-status" data-copilot-status role="status" aria-live="polite">${flowActive ? 'Esperando autorización…' : ''}</p>
        </div>`
      : '<p class="hint">Solo el owner puede conectar o desconectar GitHub Copilot.</p>';

  main.innerHTML = `
    <div class="panel">
      <h2>Un modelo para cada cosa</h2>
      <p class="hint">Elige qué proveedor y modelo usa cada tarea. Si dejas el proveedor vacío, la tarea hereda la conexión principal de <b>Conexiones</b>. Puedes escribir un ID que no aparezca en la lista en «Otro modelo».</p>
      <form data-form="model-roles">
        <div class="grid roles">${roleCards}</div>
        <div class="row role-save-row">
          <button class="btn primary" type="submit">Guardar asignaciones</button>
          <span class="hint">Solo se envían las tareas que hayan cambiado.</span>
        </div>
      </form>
    </div>

    <div class="panel">
      <h2>Proveedores</h2>
      <p class="hint">Conecta una API con su URL base y su clave. Las claves se guardan cifradas, nunca se muestran y solo se envían al guardar. Los conectados aparecen primero.</p>
      ${regularProviders.length ? `<div class="filters">
        <label class="provider-search"><span class="sr-only">Buscar proveedor</span>
          <input id="provider-search" type="search" placeholder="Buscar proveedor por nombre o tipo…" autocomplete="off" spellcheck="false" />
        </label>
        <span class="chip" id="provider-count">${regularProviders.length} proveedores</span>
      </div>` : ''}
      ${regularProviders.length
        ? `<div class="grid providers" id="provider-grid">${providerCards}</div>`
        : '<div class="empty">No hay proveedores de API disponibles. Añade uno en el backend o conecta GitHub Copilot.</div>'}
    </div>

    <div class="panel copilot-panel">
      <div class="copilot-head">
        <div>
          <h2>GitHub Copilot</h2>
          <p class="hint">Proveedor con inicio de sesión por dispositivo y cuenta personal.</p>
        </div>
        <span class="badge ${copilotConnected ? 'good' : 'warn'}">${copilotConnected ? 'Conectado' : 'Sin conectar'}</span>
      </div>
      <div class="notice warn">${icon('alert')}<span>GitHub Copilot no ofrece una API pública para bots. Esta conexión usa tu suscripción personal y GitHub podría considerarlo fuera de sus términos. Úsalo bajo tu responsabilidad. La generación de imágenes está en vista previa, consume créditos de IA aparte y no está en los planes Free ni Student.</span></div>
      ${copilotBody}
    </div>`;

  const search = document.getElementById('provider-search');
  const count = document.getElementById('provider-count');
  if (search) {
    search.addEventListener('input', () => {
      const term = search.value.toLowerCase().trim();
      const cards = [...document.querySelectorAll('[data-provider-card]')];
      let visible = 0;
      for (const card of cards) {
        const match = !term || (card.dataset.search ?? '').includes(term);
        card.hidden = !match;
        if (match) visible += 1;
      }
      if (count) count.textContent = `${visible} de ${cards.length}`;
    });
  }

  for (const [taskId] of MODEL_TASKS) {
    const providerId = state.providerRoles[taskId]?.provider ?? '';
    if (providerId === REPLICATE_PROVIDER_ID) {
      void activateReplicateTask(taskId, { preserveSelection: true });
      continue;
    }
    if (!providerId || Array.isArray(state.providerModels[providerId])) continue;
    void getProviderModels(providerId).then(() => {
      const select = document.querySelector(`[data-role-model="${taskId}"]`);
      if (!select || select.dataset.provider !== providerId) return;
      select.disabled = false;
      select.innerHTML = roleModelOptions(taskId, providerId, state.providerModels[providerId], state.providerRoles[taskId]?.model ?? '');
    }).catch(() => undefined);
  }

  if (flowActive && !state.copilotTimer) scheduleCopilotPolling();
}

// ---------------------------------------------------------------- settings

async function renderSettings(main) {
  const data = await api('/api/settings');
  const s = data.settings;
  const guildId = state.guildId;
  const guildPersona = guildId
    ? await api('/api/guild-persona?guildId=' + encodeURIComponent(guildId)).catch(() => null)
    : null;
  const override = guildPersona?.override ?? {};
  state.identityName = s.identity.name;
  main.innerHTML = `
    <form data-form="settings">
      <div class="panel">
        <h2>Participación</h2>
        <p class="hint">La IA decide si actuar usando el historial, el contexto y la relación. No necesita que la mencionen: en canales <b>social</b> puede sumarse a la conversación; en <b>on-topic</b> solo interviene sin mención si aporta y supera un umbral más alto. Los cooldowns, horario, presupuesto y límites se aplican antes y después de consultarla: nunca puede saltárselos.</p>
        <div class="grid two">
          <label class="field"><span>Cooldown tras respuesta (ms)</span><input data-path="participation.replyCooldownMs" data-kind="number" type="number" min="0" value="${esc(s.participation.replyCooldownMs)}" /></label>
          <label class="field"><span>Cooldown entre intervenciones proactivas (ms)</span><input data-path="participation.chimeCooldownMs" data-kind="number" type="number" min="0" value="${esc(s.participation.chimeCooldownMs)}" /></label>
          <label class="field"><span>Cooldown de reacción (ms)</span><input data-path="participation.reactCooldownMs" data-kind="number" type="number" min="0" value="${esc(s.participation.reactCooldownMs)}" /></label>
          <label class="field"><span>Máximo de respuestas por hora y canal</span><input data-path="participation.maxRepliesPerHour" data-kind="number" type="number" min="1" max="120" value="${esc(s.participation.maxRepliesPerHour)}" /></label>
          <label class="check" style="align-self:end"><input data-path="participation.antiRepetition" data-kind="bool" type="checkbox" ${s.participation.antiRepetition ? 'checked' : ''} /> Anti-repetición</label>
          <label class="check" style="align-self:end"><input data-path="participation.contextualReplies" data-kind="bool" type="checkbox" ${s.participation.contextualReplies ? 'checked' : ''} /> Permitir iniciativa de la IA sin mención</label>
        </div>
        <h3>Horario de silencio</h3>
        <div class="grid two">
          <label class="check"><input data-path="participation.quietHours.enabled" data-kind="bool" type="checkbox" ${s.participation.quietHours.enabled ? 'checked' : ''} /> Activo</label>
          <label class="field"><span>Zona horaria</span><input data-path="participation.quietHours.timezone" data-kind="text" value="${esc(s.participation.quietHours.timezone)}" /></label>
          <label class="field"><span>Desde (HH:MM)</span><input data-path="participation.quietHours.start" data-kind="text" value="${esc(s.participation.quietHours.start)}" /></label>
          <label class="field"><span>Hasta (HH:MM)</span><input data-path="participation.quietHours.end" data-kind="text" value="${esc(s.participation.quietHours.end)}" /></label>
        </div>
      </div>

      <div class="panel">
        <h2>Comportamiento y acciones</h2>
        <p class="hint">La IA elige entre texto, mención, voz, reacción, sticker, GIF o meme según el contexto. Desactiva aquí cualquier acción que no quieras permitir.</p>
        <div class="grid two">
          <label class="check"><input data-path="behavior.streamReplies" data-kind="bool" type="checkbox" ${s.behavior.streamReplies ? 'checked' : ''} /> Streaming interno</label>
          <label class="check"><input data-path="behavior.longReplyThreads" data-kind="bool" type="checkbox" ${s.behavior.longReplyThreads ? 'checked' : ''} /> Hilos para respuestas largas</label>
          <label class="check"><input data-path="behavior.mentionAuthor" data-kind="bool" type="checkbox" ${s.behavior.mentionAuthor ? 'checked' : ''} /> Permitir que la IA mencione al autor</label>
          <label class="check"><input data-path="behavior.reactionsEnabled" data-kind="bool" type="checkbox" ${s.behavior.reactionsEnabled ? 'checked' : ''} /> Reacciones con emoji</label>
          <label class="check"><input data-path="behavior.stickersEnabled" data-kind="bool" type="checkbox" ${s.behavior.stickersEnabled ? 'checked' : ''} /> Stickers del servidor</label>
          <label class="check"><input data-path="behavior.gifsEnabled" data-kind="bool" type="checkbox" ${s.behavior.gifsEnabled ? 'checked' : ''} /> GIFs (biblioteca local, Openverse o Tenor)</label>
          <label class="check"><input data-path="behavior.memesEnabled" data-kind="bool" type="checkbox" ${s.behavior.memesEnabled ? 'checked' : ''} /> Memes con texto</label>
          <label class="check"><input data-path="behavior.moderationEnabled" data-kind="bool" type="checkbox" ${s.behavior.moderationEnabled ? 'checked' : ''} /> Moderación básica</label>
          <label class="check"><input data-path="behavior.moderationDeleteSpam" data-kind="bool" type="checkbox" ${s.behavior.moderationDeleteSpam ? 'checked' : ''} /> Borrar spam detectado</label>
          <label class="field"><span>Máximo de caracteres por mensaje</span><input data-path="behavior.maxResponseChars" data-kind="number" type="number" min="100" max="1900" value="${esc(s.behavior.maxResponseChars)}" /></label>
          <label class="field"><span>Ventana de historial</span><input data-path="behavior.historyWindow" data-kind="number" type="number" min="0" max="100" value="${esc(s.behavior.historyWindow)}" /></label>
        </div>
      </div>

      <div class="panel">
        <h2>Memoria y coste</h2>
        <div class="grid two">
          <label class="field"><span>Recall top-k</span><input data-path="memory.recallTopK" data-kind="number" type="number" min="1" max="20" value="${esc(s.memory.recallTopK)}" /></label>
          <label class="field"><span>Confianza mínima</span><input data-path="memory.minConfidence" data-kind="number" type="number" step="0.01" min="0" max="1" value="${esc(s.memory.minConfidence)}" /></label>
          <label class="field"><span>Retención (días)</span><input data-path="memory.retentionDays" data-kind="number" type="number" min="1" max="3650" value="${esc(s.memory.retentionDays)}" /></label>
          <label class="check"><input data-path="memory.semanticRecall" data-kind="bool" type="checkbox" ${s.memory.semanticRecall ? 'checked' : ''} /> Recall semántico</label>
          <label class="field"><span>Presupuesto diario (centavos)</span><input data-path="budget.dailyCents" data-kind="number" type="number" min="0" value="${esc(s.budget.dailyCents)}" /></label>
          <label class="field"><span>Coste entrada / millón tokens</span><input data-path="budget.costInputPerMTok" data-kind="number" type="number" step="0.01" min="0" value="${esc(s.budget.costInputPerMTok)}" /></label>
          <label class="field"><span>Coste salida / millón tokens</span><input data-path="budget.costOutputPerMTok" data-kind="number" type="number" step="0.01" min="0" value="${esc(s.budget.costOutputPerMTok)}" /></label>
        </div>
      </div>

      <div class="panel">
        <h2>Voz, presencia y resúmenes</h2>
        <p class="hint">Con TTS activo, la IA puede elegir responder con nota de voz cuando encaje; si falla el audio, envía texto.</p>
        <div class="grid two">
          <label class="check"><input data-path="voice.enabled" data-kind="bool" type="checkbox" ${s.voice.enabled ? 'checked' : ''} /> Voz habilitada</label>
          <label class="check"><input data-path="voice.ttsEnabled" data-kind="bool" type="checkbox" ${s.voice.ttsEnabled ? 'checked' : ''} /> TTS habilitado</label>
          <label class="check"><input data-path="voice.sttEnabled" data-kind="bool" type="checkbox" ${s.voice.sttEnabled ? 'checked' : ''} /> STT habilitado</label>
          <label class="check"><input data-path="voice.bargeIn" data-kind="bool" type="checkbox" ${s.voice.bargeIn ? 'checked' : ''} /> Barge-in</label>
          <label class="check"><input data-path="voice.streaming" data-kind="bool" type="checkbox" ${s.voice.streaming ? 'checked' : ''} /> Hablar mientras genera (streaming)</label>
          <label class="check"><input data-path="voice.dmAnnounce" data-kind="bool" type="checkbox" ${s.voice.dmAnnounce ? 'checked' : ''} /> Responder en llamada a los MD de participantes</label>
          <label class="check"><input data-path="voice.respondToAll" data-kind="bool" type="checkbox" ${s.voice.respondToAll ? 'checked' : ''} /> Responder a todo en voz</label>
          <label class="field"><span>Silencio para tomar turno (ms)</span><input data-path="voice.turnQuietMs" data-kind="number" type="number" min="200" max="3000" value="${esc(s.voice.turnQuietMs)}" /></label>
          <label class="field"><span>Máximo de caracteres TTS</span><input data-path="voice.maxChars" data-kind="number" type="number" min="1" max="2000" value="${esc(s.voice.maxChars)}" /></label>
          <label class="field"><span>Timeout de inactividad (s)</span><input data-path="voice.idleTimeoutSeconds" data-kind="number" type="number" min="10" max="3600" value="${esc(s.voice.idleTimeoutSeconds)}" /></label>
          <label class="field"><span>Máximo de sesión (min)</span><input data-path="voice.maxSessionMinutes" data-kind="number" type="number" min="1" max="240" value="${esc(s.voice.maxSessionMinutes)}" /></label>
          <label class="field"><span>Rotación de presencia (una por línea)</span><textarea data-path="presence.activities" data-kind="lines">${esc((s.presence.activities ?? []).join('\n'))}</textarea></label>
          <label class="field"><span>Intervalo de presencia (ms)</span><input data-path="presence.intervalMs" data-kind="number" type="number" min="30000" value="${esc(s.presence.intervalMs)}" /></label>
          <label class="field"><span>Hora del resumen diario (0-23)</span><input data-path="summary.hour" data-kind="number" type="number" min="0" max="23" value="${esc(s.summary.hour)}" /></label>
          <label class="field"><span>Mínimo de mensajes para resumir</span><input data-path="summary.minMessages" data-kind="number" type="number" min="1" value="${esc(s.summary.minMessages)}" /></label>
        </div>
        <h3>Identidad</h3>
        <div class="grid two">
          <label class="field"><span>Nombre visible para la IA</span><input data-path="identity.name" data-kind="text" maxlength="32" value="${esc(s.identity.name)}" /></label>
          <label class="field"><span>Apodo en servidores (opcional)</span><input data-path="identity.nickname" data-kind="text" maxlength="32" value="${esc(s.identity.nickname)}" /></label>
          <label class="field"><span>Idioma</span>
            <select data-path="identity.language" data-kind="text">
              <option value="auto" ${s.identity.language === 'auto' ? 'selected' : ''}>Auto</option>
              <option value="es" ${s.identity.language === 'es' ? 'selected' : ''}>Español</option>
              <option value="en" ${s.identity.language === 'en' ? 'selected' : ''}>Inglés</option>
            </select>
          </label>
          <label class="field"><span>Emoji</span><input data-path="identity.emoji" data-kind="text" maxlength="16" value="${esc(s.identity.emoji)}" /></label>
          <label class="field"><span>Tono</span><input data-path="identity.tone" data-kind="text" value="${esc(s.identity.tone)}" /></label>
          <label class="field" style="grid-column:1/-1"><span>System prompt / personalidad</span><textarea class="tall" data-path="identity.systemPrompt" data-kind="text">${esc(s.identity.systemPrompt)}</textarea></label>
        </div>
        <p class="hint">El nombre de usuario de la aplicación se cambia en Discord Developer Portal; aquí controlas el nombre que la IA usa y el apodo por servidor.</p>
      </div>

      <div class="row">
        <button class="btn primary" type="submit">Guardar ajustes</button>
        <button class="btn ghost" type="button" data-action="settings-reload">Recargar</button>
      </div>
    </form>
    <div class="panel">
      <h2>Persona por servidor</h2>
      <p class="hint">Nombre, apodo, tono, idioma y personalidad solo para el servidor seleccionado. Si dejas un campo vacío, se usa el ajuste global. El cambio requiere un servidor seleccionado arriba.</p>
      ${
        guildId
          ? `<form data-form="guild-persona" data-guild="${esc(guildId)}" class="stack">
              <div class="grid two">
                <label class="field"><span>Nombre visible en este servidor</span><input name="personaName" maxlength="32" value="${esc(override.name ?? '')}" placeholder="${esc(s.identity.name)}" /></label>
                <label class="field"><span>Apodo en este servidor</span><input name="personaNickname" maxlength="32" value="${esc(override.nickname ?? '')}" placeholder="${esc(s.identity.nickname || 'sin apodo')}" /></label>
                <label class="field"><span>Tono</span><input name="personaTone" maxlength="300" value="${esc(override.tone ?? '')}" placeholder="${esc(s.identity.tone)}" /></label>
                <label class="field"><span>Idioma</span>
                  <select name="personaLanguage">
                    <option value="" ${!override.language ? 'selected' : ''}>Usar el global</option>
                    <option value="auto" ${override.language === 'auto' ? 'selected' : ''}>Auto</option>
                    <option value="es" ${override.language === 'es' ? 'selected' : ''}>Español</option>
                    <option value="en" ${override.language === 'en' ? 'selected' : ''}>Inglés</option>
                  </select>
                </label>
                <label class="field" style="grid-column:1/-1"><span>Personalidad para este servidor</span><textarea class="tall" name="personaSystemPrompt" maxlength="20000" placeholder="${esc(s.identity.systemPrompt.slice(0, 500))}">${esc(override.systemPrompt ?? '')}</textarea></label>
              </div>
              <div class="row"><button class="btn primary" type="submit">Guardar persona del servidor</button><span class="hint">Selecciona otro servidor en el selector superior para editar el suyo.</span></div>
            </form>`
          : '<p class="empty">Selecciona un servidor en el selector superior para editar su persona.</p>'
      }
    </div>`;
}

async function saveSettings(form) {
  const patch = {};
  for (const input of form.querySelectorAll('[data-path]')) {
    const path = input.dataset.path;
    const kind = input.dataset.kind;
    let value;
    if (kind === 'bool') value = input.checked;
    else if (kind === 'number') value = Number(input.value);
    else if (kind === 'lines') value = input.value.split('\n').map((line) => line.trim()).filter(Boolean);
    else value = input.value;
    setPath(patch, path, value);
  }
  await api('/api/settings', { method: 'PUT', body: patch });
  flash('Ajustes guardados y auditados.');
}

// ------------------------------------------------- presentación de Neisa

const SELF_STATUS_LABEL = {
  online: 'En línea',
  idle: 'Ausente',
  dnd: 'No molestar',
  invisible: 'Invisible',
};

function selfLimitText(limit) {
  if (!limit) return 'sin datos';
  if (limit.allowed) return 'puede cambiarla ahora';
  if (Number(limit.waitMinutes) > 0) return `en ${Number(limit.waitMinutes)} min`;
  return limit.reason ? esc(limit.reason) : 'no disponible';
}

function selfPresentationMarkup(data, isOwner) {
  const current = data.current ?? {};
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const wardrobe = Array.isArray(data.wardrobe) ? data.wardrobe : [];
  const activities = Array.isArray(current.activities) ? current.activities : [];
  const avatar = current.avatarUrl
    ? `<img loading="lazy" src="${esc(current.avatarUrl)}" alt="Foto de perfil actual de Neisa" />`
    : '<div class="self-placeholder">Sin foto</div>';
  const banner = current.bannerUrl
    ? `<img loading="lazy" src="${esc(current.bannerUrl)}" alt="Banner actual de Neisa" />`
    : '<div class="self-placeholder">Sin banner</div>';
  const candidateGrid = candidates.length
    ? `<div class="ref-grid">
        ${candidates.map((candidate) => {
          const source = candidate.source === 'wardrobe' ? 'Armario' : 'Dibujo';
          const label = candidate.label || 'Sin nombre';
          const image = `/api/self-presentation/candidates/${encodeURIComponent(candidate.id)}/image`;
          const actions = isOwner
            ? `<div class="self-actions">
                <button class="btn small" type="button" data-action="self-apply" data-kind="avatar" data-id="${esc(candidate.id)}">Usar de foto</button>
                <button class="btn small" type="button" data-action="self-apply" data-kind="banner" data-id="${esc(candidate.id)}">Usar de banner</button>
              </div>`
            : '';
          return `<figure class="ref-card self-card">
            <img loading="lazy" src="${image}" alt="${esc(label)}" />
            <figcaption class="ref-body">
              <span class="ref-name" title="${esc(label)}">${esc(label)}</span>
              <span class="badge">${esc(source)}</span>
              ${actions}
            </figcaption>
          </figure>`;
        }).join('')}
      </div>`
    : '<div class="empty">Todavía no tiene imágenes candidatas.</div>';
  const wardrobeGrid = wardrobe.length
    ? `<div class="ref-grid">
        ${wardrobe.map((image) => `
          <figure class="ref-card self-card">
            <img loading="lazy" src="/api/self-presentation/candidates/${encodeURIComponent(`wardrobe:${image.id}`)}/image" alt="${esc(image.name)}" />
            <figcaption class="ref-body">
              <span class="ref-name" title="${esc(image.name)}">${esc(image.name)}</span>
              <span class="hint">${esc(fmtBytes(image.bytes))}</span>
              ${isOwner ? `<button class="btn small danger" type="button" data-action="self-wardrobe-remove" data-id="${esc(image.id)}">Quitar</button>` : ''}
            </figcaption>
          </figure>`).join('')}
      </div>`
    : '<div class="empty">El armario está vacío.</div>';
  const upload = isOwner
    ? `<form class="ref-upload" data-form="self-wardrobe-upload">
        <label class="field"><span>Archivo (PNG, JPEG o WEBP, hasta 8 MB)</span><input type="file" name="file" accept="image/png,image/jpeg,image/webp" required /></label>
        <label class="field"><span>Nombre (opcional)</span><input type="text" name="name" maxlength="120" placeholder="Se toma el nombre del archivo" /></label>
        <div class="ref-upload-actions">
          <button class="btn primary" type="submit">Añadir al armario</button>
          <span class="hint">Neisa podrá usar esta imagen como foto o banner.</span>
        </div>
      </form>`
    : '';
  const statusForm = isOwner
    ? `<form data-form="self-status">
        <div class="panel">
          <h2>Fijar estatus a mano</h2>
          <p class="hint">Aplica un estado, una frase corta, un emoji y una actividad sin esperar a que ella lo decida. Deja un campo en blanco para vaciarlo.</p>
          <div class="grid two">
            <label class="field"><span>Estado</span>
              <select name="status">
                ${Object.entries(SELF_STATUS_LABEL).map(([value, label]) => `<option value="${value}" ${current.status === value ? 'selected' : ''}>${label}</option>`).join('')}
              </select>
            </label>
            <label class="field"><span>Emoji</span><input name="emoji" maxlength="16" value="${esc(current.customEmoji ?? '')}" /></label>
            <label class="field"><span>Frase</span><input name="text" maxlength="128" value="${esc(current.customStatus ?? '')}" /></label>
            <label class="field"><span>Actividad</span><input name="activity" maxlength="120" value="${esc(activities[0] ?? '')}" /></label>
          </div>
          <div class="row"><button class="btn primary" type="submit">Aplicar estatus</button></div>
        </div>
      </form>`
    : '';
  return `<div class="panel">
      <h2>Foto, banner y estatus actuales</h2>
      <p class="hint">Lo que Discord muestra ahora mismo. Los límites indican cuándo podría volver a cambiarlo por su cuenta; desde el panel puedes aplicarlo igualmente.</p>
      <div class="self-preview">
        <figure class="self-figure">${avatar}<figcaption class="hint">Foto actual</figcaption></figure>
        <figure class="self-figure self-figure-wide">${banner}<figcaption class="hint">Banner actual</figcaption></figure>
      </div>
      <div class="grid two">
        <div class="card"><div class="label">Estado</div><div class="value">${esc(SELF_STATUS_LABEL[current.status] ?? current.status ?? 'sin datos')}</div><div class="sub">${current.customStatus ? `«${esc(current.customStatus)}»` : 'sin frase'}</div></div>
        <div class="card"><div class="label">Emoji y actividad</div><div class="value">${current.customEmoji ? esc(current.customEmoji) : 'sin emoji'}</div><div class="sub">${activities.length ? activities.map((item) => esc(item)).join(' · ') : 'sin actividad'}</div></div>
      </div>
      <div class="row">
        <span class="badge">Foto: ${selfLimitText(data.limits?.avatar)}</span>
        <span class="badge">Banner: ${selfLimitText(data.limits?.banner)}</span>
      </div>
    </div>
    <div class="panel">
      <h2>Sus imágenes</h2>
      <p class="hint">Candidatas para foto o banner: sus dibujos y las imágenes del armario que dejes aquí. ${isOwner ? 'Elige una y aplícala con confirmación.' : 'Solo el owner puede aplicarlas.'}</p>
      ${candidateGrid}
    </div>
    <div class="panel">
      <h2>Armario</h2>
      <p class="hint">Imágenes que dejas a su disposición. Se guardan en el servidor y no se envían a ningún proveedor hasta que ella las use.</p>
      ${wardrobeGrid}
      ${upload}
    </div>
    ${statusForm}`;
}

// ---------------------------------------------------------------- humanity

async function renderHumanity(main) {
  const data = await api('/api/settings');
  const s = data.settings;
  const h = s.humanity;
  const l = h.life ?? {};
  const timingOn = h.enabled && h.timing.enabled;
  const attentionOn = h.enabled && h.attention.enabled;
  const initiativeOn = h.enabled && h.initiative.enabled;
  const relationshipOn = h.enabled && h.relationship.enabled;
  const enabledActions = Object.values(h.actions).filter(Boolean).length;
  const enabledVoice = Object.values(h.voice).filter(Boolean).length;
  const agentOn = s.agent.enabled && s.agent.autonomy;
  const onOff = (value) => (value ? 'sí' : 'no');
  const canEditPresentation = canManage();
  const isOwner = state.user?.role === 'owner';
  const se = s.presence?.selfExpression ?? {
    enabled: false,
    status: false,
    avatar: false,
    banner: false,
    autonomous: false,
    minHoursBetweenImageChanges: 6,
    dailyImageChanges: 3,
  };
  let presentation = null;
  if (canEditPresentation) {
    presentation = await api('/api/self-presentation').catch(() => null);
  }
  const presentationSettings = canEditPresentation
    ? `<form data-form="settings">
        <div class="panel">
          <h2>Presentación de Neisa</h2>
          <p class="hint">Neisa puede elegir su estado, su foto y su banner. Aquí decides si puede hacerlo y con qué límites. Abajo puedes aplicarle una imagen o fijar un estatus a mano.</p>
          <div class="grid two">
            <label class="check"><input data-path="presence.selfExpression.enabled" data-kind="bool" type="checkbox" ${se.enabled ? 'checked' : ''} /> Permitir que Neisa elija su presentación</label>
            <label class="check"><input data-path="presence.selfExpression.autonomous" data-kind="bool" type="checkbox" ${se.autonomous ? 'checked' : ''} /> Revisar por su cuenta cómo se siente y si cambia algo</label>
            <label class="check"><input data-path="presence.selfExpression.status" data-kind="bool" type="checkbox" ${se.status ? 'checked' : ''} /> Permitir cambiar el estatus</label>
            <label class="check"><input data-path="presence.selfExpression.avatar" data-kind="bool" type="checkbox" ${se.avatar ? 'checked' : ''} /> Permitir cambiar la foto</label>
            <label class="check"><input data-path="presence.selfExpression.banner" data-kind="bool" type="checkbox" ${se.banner ? 'checked' : ''} /> Permitir cambiar el banner</label>
            <label class="field"><span>Horas mínimas entre cambios de imagen</span><input data-path="presence.selfExpression.minHoursBetweenImageChanges" data-kind="number" type="number" min="0" max="168" step="1" value="${esc(se.minHoursBetweenImageChanges ?? 6)}" /></label>
            <label class="field"><span>Cambios de imagen por día</span><input data-path="presence.selfExpression.dailyImageChanges" data-kind="number" type="number" min="0" max="10" step="1" value="${esc(se.dailyImageChanges ?? 3)}" /></label>
          </div>
          <div class="row"><button class="btn primary" type="submit">Guardar presentación</button></div>
        </div>
      </form>`
    : '';
  const presentationSection = canEditPresentation
    ? `${presentationSettings}${presentation?.enabled ? selfPresentationMarkup(presentation, isOwner) : '<div class="panel"><h2>Presentación de Neisa</h2><div class="notice warn">La presentación no está disponible en este momento.</div></div>'}`
    : '';
  main.innerHTML = `
    <div class="panel">
      <div class="row" style="align-items:flex-start;justify-content:space-between">
        <div>
          <h2>Humanidad</h2>
          <p class="hint">Ajustes globales de naturalidad: cuándo lee, cuánto tarda, cuándo toma la iniciativa y qué recursos usa. El plan completo está en <a href="https://github.com/leriart/Karakord/blob/main/docs/PLAN_HUMANIZACION.md" target="_blank" rel="noreferrer">docs/PLAN_HUMANIZACION.md</a>.</p>
        </div>
        <div class="row">
          <span class="badge ${h.enabled ? 'good' : 'warn'}">${h.enabled ? 'humanidad activa' : 'humanidad pausada'}</span>
          <span class="badge ${h.disclosure.honestWhenAsked ? 'good' : 'bad'}">${h.disclosure.honestWhenAsked ? 'divulgación honesta' : 'divulgación a revisar'}</span>
        </div>
      </div>
      <div class="grid cards">
        <div class="card"><div class="label">Estado</div><div class="value">${h.enabled ? 'Activa' : 'Pausada'}</div><div class="sub">interruptor general</div></div>
        <div class="card"><div class="label">Ritmo</div><div class="value">${timingOn ? 'Activo' : 'Apagado'}</div><div class="sub">${h.timing.readDelayMinMs}–${h.timing.readDelayMaxMs} ms de lectura · ${h.timing.typingCharsPerSecond} car/s</div></div>
        <div class="card"><div class="label">Atención</div><div class="value">${attentionOn ? 'Activa' : 'Apagada'}</div><div class="sub">${h.attention.catchUp ? `catch-up ${h.attention.catchUpWindowHours} h · ${h.attention.catchUpMaxActions} acciones` : 'sin catch-up'}</div></div>
        <div class="card"><div class="label">Iniciativa</div><div class="value">${initiativeOn ? `${h.initiative.maxPerDay}/día` : 'Apagada'}</div><div class="sub">DM ${h.initiative.dmEnabled ? 'activados' : 'desactivados'} · seguimientos ${onOff(h.initiative.followUps)}</div></div>
        <div class="card"><div class="label">Relación</div><div class="value">${relationshipOn ? 'Activa' : 'Apagada'}</div><div class="sub">extracción ${onOff(h.relationship.extraction)} · decae ${h.relationship.decayDays} d</div></div>
        <div class="card"><div class="label">Acciones</div><div class="value">${enabledActions}/10</div><div class="sub">pins ${onOff(h.actions.pins)} · imágenes ${onOff(h.actions.imageGeneration)}</div></div>
        <div class="card"><div class="label">Voz</div><div class="value">${enabledVoice}/5</div><div class="sub">música ${onOff(h.voice.music)} · soundboard ${onOff(h.voice.soundboard)}</div></div>
        <div class="card"><div class="label">Agente</div><div class="value">${agentOn ? 'Autónomo' : s.agent.enabled ? 'Solo reactivo' : 'Apagado'}</div><div class="sub">${s.agent.maxActionsPerHour}/h · ${s.agent.allowDm ? 'DM activos' : 'sin DM'} · web ${s.search.enabled ? 'on' : 'off'}</div></div>
        <div class="card"><div class="label">Divulgación</div><div class="value">${h.disclosure.honestWhenAsked ? 'Honesta' : 'Opaca'}</div><div class="sub">aviso proactivo ${onOff(h.disclosure.discloseProactively)}</div></div>
      </div>
    </div>
    ${h.enabled ? '' : '<div class="notice warn"><b>Humanidad pausada.</b> KaraKord seguirá respondiendo con la configuración base de Identidad y Participación. Los subinterruptores conservan sus valores, pero no se aplican hasta volver a activar el interruptor general.</div>'}
    <form data-form="settings">
      <div class="panel">
        <h2>Interruptor general</h2>
        <p class="hint">Apaga toda la capa de humanidad sin borrar el resto de la configuración. Es la forma rápida de volver a un bot discreto si algo se siente invasivo.</p>
        <label class="check"><input data-path="humanity.enabled" data-kind="bool" type="checkbox" ${h.enabled ? 'checked' : ''} /> Activar humanidad (ritmo, atención, iniciativa y relación)</label>
        <p class="hint" style="margin:8px 0 0">Si está desactivado, los límites duros de participación, presupuesto y acceso siguen funcionando igual.</p>
      </div>

      <div class="panel">
        <h2>Ritmo</h2>
        <p class="hint">Controla cuánto tarda en leer, cuánto mantiene el indicador de escritura y si parte una respuesta en varios mensajes. Los retardos son máximos orientativos; nunca saltan los límites de participación ni el presupuesto.</p>
        <label class="check"><input data-path="humanity.timing.enabled" data-kind="bool" type="checkbox" ${h.timing.enabled ? 'checked' : ''} /> Ritmo humano (retardos, typing y pausas)</label>
        <h3 style="margin-top:14px">Lectura y escritura</h3>
        <div class="grid two">
          <label class="field"><span>Retardo mínimo antes de leer (ms)</span><input data-path="humanity.timing.readDelayMinMs" data-kind="number" type="number" min="0" max="60000" step="100" value="${esc(h.timing.readDelayMinMs)}" /></label>
          <label class="field"><span>Retardo máximo antes de leer (ms)</span><input data-path="humanity.timing.readDelayMaxMs" data-kind="number" type="number" min="0" max="120000" step="100" value="${esc(h.timing.readDelayMaxMs)}" /></label>
          <label class="field"><span>Coste por carácter (ms)</span><input data-path="humanity.timing.perCharMs" data-kind="number" type="number" min="0" max="200" step="0.1" value="${esc(h.timing.perCharMs)}" /></label>
          <label class="field"><span>Velocidad de escritura (caracteres/s)</span><input data-path="humanity.timing.typingCharsPerSecond" data-kind="number" type="number" min="1" max="100" step="0.1" value="${esc(h.timing.typingCharsPerSecond)}" /></label>
          <label class="field"><span>Tiempo máximo de typing (ms)</span><input data-path="humanity.timing.maxTypingMs" data-kind="number" type="number" min="500" max="60000" step="100" value="${esc(h.timing.maxTypingMs)}" /></label>
          <label class="field"><span>Pausa entre segmentos (ms)</span><input data-path="humanity.timing.segmentPauseMs" data-kind="number" type="number" min="0" max="10000" step="50" value="${esc(h.timing.segmentPauseMs)}" /></label>
        </div>
        <h3 style="margin-top:14px">Variación y respuestas diferidas</h3>
        <div class="grid two">
          <label class="field"><span>Probabilidad de ráfaga (0–1)</span><input data-path="humanity.timing.burstChance" data-kind="number" type="number" min="0" max="1" step="0.01" value="${esc(h.timing.burstChance)}" /></label>
          <label class="field"><span>Mensajes máximos por ráfaga</span><input data-path="humanity.timing.maxBurstMessages" data-kind="number" type="number" min="1" max="5" value="${esc(h.timing.maxBurstMessages)}" /></label>
          <label class="field"><span>Probabilidad de doble mensaje (0–1)</span><input data-path="humanity.timing.doubleTextChance" data-kind="number" type="number" min="0" max="1" step="0.01" value="${esc(h.timing.doubleTextChance)}" /></label>
          <label class="field"><span>Probabilidad de autocorrección (0–1)</span><input data-path="humanity.timing.selfCorrectChance" data-kind="number" type="number" min="0" max="1" step="0.01" value="${esc(h.timing.selfCorrectChance)}" /></label>
          <label class="field"><span>Probabilidad de respuesta tardía (0–1)</span><input data-path="humanity.timing.lateReplyChance" data-kind="number" type="number" min="0" max="1" step="0.01" value="${esc(h.timing.lateReplyChance)}" /></label>
          <label class="field"><span>Retardo mínimo de respuesta tardía (ms)</span><input data-path="humanity.timing.lateReplyMinMs" data-kind="number" type="number" min="0" max="86400000" step="1000" value="${esc(h.timing.lateReplyMinMs)}" /></label>
          <label class="field"><span>Retardo máximo de respuesta tardía (ms)</span><input data-path="humanity.timing.lateReplyMaxMs" data-kind="number" type="number" min="0" max="86400000" step="1000" value="${esc(h.timing.lateReplyMaxMs)}" /></label>
        </div>
        <p class="hint" style="margin:10px 0 0">Las probabilidades van de 0 (nunca) a 1 (siempre). Procura que el mínimo de lectura y el de respuesta tardía no superen a sus máximos.</p>
      </div>

      <div class="panel">
        <h2>Atención</h2>
        <p class="hint">Define si KaraKord mantiene contexto del canal, si recupera lo que se perdió mientras estaba desconectado y si respeta el silencio configurado en Participación.</p>
        <div class="grid two">
          <label class="check"><input data-path="humanity.attention.enabled" data-kind="bool" type="checkbox" ${h.attention.enabled ? 'checked' : ''} /> Mantener atención contextual</label>
          <label class="check"><input data-path="humanity.attention.catchUp" data-kind="bool" type="checkbox" ${h.attention.catchUp ? 'checked' : ''} /> Leer lo atrasado al arrancar (catch-up)</label>
          <label class="check"><input data-path="humanity.attention.quietRespect" data-kind="bool" type="checkbox" ${h.attention.quietRespect ? 'checked' : ''} /> Respetar el horario de silencio</label>
          <label class="field"><span>Ventana de catch-up (horas)</span><input data-path="humanity.attention.catchUpWindowHours" data-kind="number" type="number" min="1" max="168" value="${esc(h.attention.catchUpWindowHours)}" /></label>
          <label class="field"><span>Mensajes máximos a revisar</span><input data-path="humanity.attention.catchUpMaxMessages" data-kind="number" type="number" min="1" max="500" value="${esc(h.attention.catchUpMaxMessages)}" /></label>
          <label class="field"><span>Acciones máximas tras el catch-up</span><input data-path="humanity.attention.catchUpMaxActions" data-kind="number" type="number" min="0" max="5" value="${esc(h.attention.catchUpMaxActions)}" /></label>
        </div>
        <p class="hint" style="margin:10px 0 0">El catch-up no debe responder a todo: úsalo para retomar como máximo unas pocas acciones relevantes tras un reinicio o una caída.</p>
      </div>

      <div class="panel">
        <h2>Agente</h2>
        <p class="hint">El agente usa function calling nativo: puede buscar memoria, servidor o internet, reaccionar, mandar stickers, GIFs, memes o notas de voz reales, entrar a voz y actuar antes de contestar. También tiene un estado humano persistente (energía, foco, recuerdos emocionales y pensamientos pendientes) que consulta y actualiza con herramientas.</p>
        <div class="notice warn"><b>Límites:</b> el agente solo actúa en canales permitidos, respeta el consentimiento de DM y las horas de silencio, y cada acción queda auditada. «Autonomía» permite que añada algo después de responder o programe una iniciativa; si la apagas, solo usa herramientas cuando se le pide explícitamente.</div>
        <div class="grid two">
          <label class="check"><input data-path="agent.enabled" data-kind="bool" type="checkbox" ${s.agent.enabled ? 'checked' : ''} /> Activar agente</label>
          <label class="check"><input data-path="agent.autonomy" data-kind="bool" type="checkbox" ${s.agent.autonomy ? 'checked' : ''} /> Permitir iniciativa propia</label>
          <label class="check"><input data-path="agent.followUps" data-kind="bool" type="checkbox" ${s.agent.followUps ? 'checked' : ''} /> Permitir segundos mensajes espontáneos</label>
          <label class="field"><span>Pasos máximos por turno</span><input data-path="agent.maxSteps" data-kind="number" type="number" min="1" max="5" value="${esc(s.agent.maxSteps)}" /></label>
          <label class="field"><span>Acciones máximas por hora</span><input data-path="agent.maxActionsPerHour" data-kind="number" type="number" min="0" max="60" value="${esc(s.agent.maxActionsPerHour)}" /></label>
          <label class="field"><span>Mensajes máximos por turno</span><input data-path="agent.maxMessagesPerRun" data-kind="number" type="number" min="1" max="3" value="${esc(s.agent.maxMessagesPerRun)}" /></label>
          <label class="check"><input data-path="agent.allowDm" data-kind="bool" type="checkbox" ${s.agent.allowDm ? 'checked' : ''} /> Permitir MD con personas autorizadas</label>
          <label class="check"><input data-path="agent.allowMedia" data-kind="bool" type="checkbox" ${s.agent.allowMedia ? 'checked' : ''} /> Permitir GIFs, memes, stickers y notas de voz</label>
          <label class="check"><input data-path="agent.allowVoice" data-kind="bool" type="checkbox" ${s.agent.allowVoice ? 'checked' : ''} /> Permitir herramientas de voz (entrar, hablar, escuchar, música)</label>
          <label class="check"><input data-path="agent.allowWeb" data-kind="bool" type="checkbox" ${s.agent.allowWeb ? 'checked' : ''} /> Permitir leer enlaces y buscar en internet</label>
        </div>
      </div>

      <div class="panel">
        <h2>Búsqueda web (SearXNG)</h2>
        <p class="hint">SearXNG es un metabuscador open source que puedes autoalojar con el perfil <span class="mono">search</span> de Docker Compose. KaraKord lo usa para consultar noticias, precios, versiones y datos actuales sin depender de una API de pago. La instancia debe exponer la API JSON (<span class="mono">search.formats: [html, json]</span>).</p>
        <div class="notice warn"><b>Contenido de terceros:</b> los resultados se tratan como datos no confiables y nunca se ejecutan. La URL del buscador es de administración; no la expongas a Internet sin autenticación si la instancia lo permite. Los buscadores públicos suelen bloquear el formato JSON.</div>
        <div class="grid two">
          <label class="check" style="grid-column:1/-1"><input data-path="search.enabled" data-kind="bool" type="checkbox" ${s.search.enabled ? 'checked' : ''} /> Activar búsqueda web</label>
          <label class="field" style="grid-column:1/-1"><span>URL de SearXNG</span><input data-path="search.url" data-kind="text" value="${esc(s.search.url)}" placeholder="http://127.0.0.1:8888 o http://searxng:8080" /></label>
          <label class="field"><span>Resultados por consulta</span><input data-path="search.maxResults" data-kind="number" type="number" min="1" max="10" value="${esc(s.search.maxResults)}" /></label>
          <label class="field"><span>Idioma (auto, es, en...)</span><input data-path="search.language" data-kind="text" maxlength="20" value="${esc(s.search.language)}" placeholder="auto" /></label>
          <label class="field"><span>Búsqueda segura</span>
            <select data-path="search.safeSearch" data-kind="number">
              <option value="0" ${Number(s.search.safeSearch) === 0 ? 'selected' : ''}>Desactivada</option>
              <option value="1" ${Number(s.search.safeSearch) === 1 ? 'selected' : ''}>Moderada</option>
              <option value="2" ${Number(s.search.safeSearch) === 2 ? 'selected' : ''}>Estricta</option>
            </select>
          </label>
          <label class="field"><span>Antigüedad por defecto</span>
            <select data-path="search.timeRange" data-kind="text">
              <option value="" ${s.search.timeRange === '' ? 'selected' : ''}>Sin filtro</option>
              <option value="day" ${s.search.timeRange === 'day' ? 'selected' : ''}>Último día</option>
              <option value="month" ${s.search.timeRange === 'month' ? 'selected' : ''}>Último mes</option>
              <option value="year" ${s.search.timeRange === 'year' ? 'selected' : ''}>Último año</option>
            </select>
          </label>
          <label class="field"><span>Categoría</span>
            <select data-path="search.category" data-kind="text">
              <option value="general" ${s.search.category === 'general' ? 'selected' : ''}>General</option>
              <option value="news" ${s.search.category === 'news' ? 'selected' : ''}>Noticias</option>
            </select>
          </label>
          <label class="field"><span>Timeout de la consulta (ms)</span><input data-path="search.timeoutMs" data-kind="number" type="number" min="1000" max="30000" step="500" value="${esc(s.search.timeoutMs)}" /></label>
        </div>
        <p class="hint" style="margin:10px 0 0">Para probarla, pídele algo como «mándame un audio», «busca en internet las noticias de hoy» o «manda un sticker». El agente llamará a la herramienta real y solo confirmará lo que haya podido ejecutar.</p>
      </div>

      <div class="panel">
        <h2>Iniciativa clásica</h2>
        <p class="hint">El agente de arriba decide cuándo actuar sin intervalos fijos. Este bloque conserva la bienvenida a nuevos miembros y la compatibilidad con la iniciativa clásica; no programa saludos ni seguimientos automáticos por sí solo.</p>
        <div class="notice warn"><b>DM y consentimiento:</b> los DM proactivos solo deben enviarse a personas con opt-in explícito y presentes en la whitelist de DM de la pestaña Acceso. Si dudas, deja <b>DM desactivado</b>. Un opt-out debe respetarse de inmediato.</div>
        <div class="grid two">
          <label class="check"><input data-path="humanity.initiative.enabled" data-kind="bool" type="checkbox" ${h.initiative.enabled ? 'checked' : ''} /> Iniciativa social</label>
          <label class="check"><input data-path="humanity.initiative.dmEnabled" data-kind="bool" type="checkbox" ${h.initiative.dmEnabled ? 'checked' : ''} /> DM proactivos (solo con opt-in)</label>
          <label class="check"><input data-path="humanity.initiative.followUps" data-kind="bool" type="checkbox" ${h.initiative.followUps ? 'checked' : ''} /> Seguimientos de conversaciones y promesas</label>
          <label class="check"><input data-path="humanity.initiative.greetings" data-kind="bool" type="checkbox" ${h.initiative.greetings ? 'checked' : ''} /> Saludos por horario</label>
          <label class="check"><input data-path="humanity.initiative.welcome" data-kind="bool" type="checkbox" ${h.initiative.welcome ? 'checked' : ''} /> Bienvenidas a nuevos miembros</label>
          <label class="check"><input data-path="humanity.initiative.birthdays" data-kind="bool" type="checkbox" ${h.initiative.birthdays ? 'checked' : ''} /> Cumpleaños y aniversarios</label>
          <label class="check"><input data-path="humanity.initiative.events" data-kind="bool" type="checkbox" ${h.initiative.events ? 'checked' : ''} /> Eventos programados y logros</label>
          <label class="field"><span>Máximo de iniciativas por día</span><input data-path="humanity.initiative.maxPerDay" data-kind="number" type="number" min="0" max="20" value="${esc(h.initiative.maxPerDay)}" /></label>
          <label class="field"><span>Cooldown entre iniciativas (ms)</span><input data-path="humanity.initiative.cooldownMs" data-kind="number" type="number" min="0" max="604800000" step="60000" value="${esc(h.initiative.cooldownMs)}" /></label>
        </div>
      </div>

      <div class="panel">
        <h2>Relación</h2>
        <p class="hint">Memoria social: familiaridad, gustos, límites y chistes internos. La extracción con IA debe evitar datos sensibles y permitir borrar el perfil desde Memoria.</p>
        <div class="grid two">
          <label class="check"><input data-path="humanity.relationship.enabled" data-kind="bool" type="checkbox" ${h.relationship.enabled ? 'checked' : ''} /> Memoria de relación</label>
          <label class="check"><input data-path="humanity.relationship.extraction" data-kind="bool" type="checkbox" ${h.relationship.extraction ? 'checked' : ''} /> Extraer perfiles con IA</label>
          <label class="check"><input data-path="humanity.relationship.insideJokes" data-kind="bool" type="checkbox" ${h.relationship.insideJokes ? 'checked' : ''} /> Chistes internos y referencias compartidas</label>
          <label class="field"><span>Decaimiento de la relación (días)</span><input data-path="humanity.relationship.decayDays" data-kind="number" type="number" min="1" max="3650" value="${esc(h.relationship.decayDays)}" /></label>
        </div>
      </div>

      <div class="panel">
        <h2>Acciones</h2>
        <p class="hint">Recursos de Discord que KaraKord puede usar en una conversación. Si falta el permiso, debe degradar con naturalidad y no romper el turno.</p>
        <div class="notice warn"><b>Permisos y riesgo:</b> fijar mensajes (pins) y las acciones de moderación requieren «Gestionar mensajes» y pueden alterar el canal; hilos, encuestas, reenvíos, invitaciones y eventos dependen de los permisos del servidor. La generación de imágenes consume presupuesto y debe pasar moderación; solo el owner puede pedir dibujos. La lectura de enlaces solo procesa URLs compartidas y aplica protección SSRF.</div>
        <div class="grid two">
          <label class="check"><input data-path="humanity.actions.threads" data-kind="bool" type="checkbox" ${h.actions.threads ? 'checked' : ''} /> Hilos para respuestas largas</label>
          <label class="check"><input data-path="humanity.actions.polls" data-kind="bool" type="checkbox" ${h.actions.polls ? 'checked' : ''} /> Encuestas nativas</label>
          <label class="check"><input data-path="humanity.actions.pins" data-kind="bool" type="checkbox" ${h.actions.pins ? 'checked' : ''} /> Fijar mensajes (pins)</label>
          <label class="check"><input data-path="humanity.actions.forwards" data-kind="bool" type="checkbox" ${h.actions.forwards ? 'checked' : ''} /> Reenviar mensajes</label>
          <label class="check"><input data-path="humanity.actions.invites" data-kind="bool" type="checkbox" ${h.actions.invites ? 'checked' : ''} /> Crear invitaciones</label>
          <label class="check"><input data-path="humanity.actions.mediaOnly" data-kind="bool" type="checkbox" ${h.actions.mediaOnly ? 'checked' : ''} /> Respuestas solo multimedia (sticker/GIF/meme)</label>
          <label class="check"><input data-path="humanity.actions.customEmojis" data-kind="bool" type="checkbox" ${h.actions.customEmojis ? 'checked' : ''} /> Emojis personalizados del servidor</label>
          <label class="check"><input data-path="humanity.actions.linkReading" data-kind="bool" type="checkbox" ${h.actions.linkReading ? 'checked' : ''} /> Leer enlaces compartidos</label>
          <label class="check"><input data-path="humanity.actions.attachments" data-kind="bool" type="checkbox" ${h.actions.attachments ? 'checked' : ''} /> Adjuntos salientes</label>
          <label class="check"><input data-path="humanity.actions.imageGeneration" data-kind="bool" type="checkbox" ${h.actions.imageGeneration ? 'checked' : ''} /> Generación de imágenes (solo owner)</label>
        </div>
      </div>

      <div class="panel">
        <h2>Vida propia</h2>
        <p class="hint">Rasgos que la acercan a una persona sin inventar una vida humana: ánimo, rutina, opiniones, vínculos y actividades. Con «Avisos con voz propia», los mensajes automáticos (recordatorio apuntado, dibujo encargado o entregado) los redacta el modelo con su carácter, en vez de usar frases fijas.</p>
        <div class="grid two">
          <label class="check"><input data-path="humanity.life.enabled" data-kind="bool" type="checkbox" ${l.enabled ? 'checked' : ''} /> Activar vida propia</label>
          <label class="check"><input data-path="humanity.life.ownVoice" data-kind="bool" type="checkbox" ${l.ownVoice ? 'checked' : ''} /> Avisos con voz propia</label>
          <label class="check"><input data-path="humanity.life.routine" data-kind="bool" type="checkbox" ${l.routine ? 'checked' : ''} /> Rutina y diario de lo que hizo</label>
          <label class="check"><input data-path="humanity.life.emotions" data-kind="bool" type="checkbox" ${l.emotions ? 'checked' : ''} /> Ánimo con matices</label>
          <label class="check"><input data-path="humanity.life.opinions" data-kind="bool" type="checkbox" ${l.opinions ? 'checked' : ''} /> Opiniones y coherencia con lo que dijo</label>
          <label class="check"><input data-path="humanity.life.bonds" data-kind="bool" type="checkbox" ${l.bonds ? 'checked' : ''} /> Vínculos: bromas, apodos y momentos</label>
          <label class="check"><input data-path="humanity.life.activities" data-kind="bool" type="checkbox" ${l.activities ? 'checked' : ''} /> Juegos, retos y planes del servidor</label>
          <label class="check"><input data-path="humanity.life.humor" data-kind="bool" type="checkbox" ${l.humor ? 'checked' : ''} /> Leer el humor y bromear a tiempo</label>
          <label class="check"><input data-path="humanity.life.curiosity" data-kind="bool" type="checkbox" ${l.curiosity ? 'checked' : ''} /> Preguntar de vuelta con curiosidad</label>
        </div>
      </div>

      <div class="panel">
        <h2>Voz</h2>
        <p class="hint">Comportamiento en canales de voz. Estas opciones no sustituyen los permisos del servidor ni la configuración de Voz y TTS.</p>
        <div class="notice warn"><b>Permisos de voz:</b> auto-join y seguimiento requieren «Conectar» y «Hablar»; la música necesita ffmpeg/yt-dlp o una fuente local y derechos sobre el contenido; el soundboard requiere «Usar soundboard». La prosodia depende del proveedor TTS.</div>
        <div class="grid two">
          <label class="check"><input data-path="humanity.voice.autoJoin" data-kind="bool" type="checkbox" ${h.voice.autoJoin ? 'checked' : ''} /> Auto-join a canales de voz</label>
          <label class="check"><input data-path="humanity.voice.followUsers" data-kind="bool" type="checkbox" ${h.voice.followUsers ? 'checked' : ''} /> Seguir a usuarios entre canales</label>
          <label class="check"><input data-path="humanity.voice.music" data-kind="bool" type="checkbox" ${h.voice.music ? 'checked' : ''} /> Música y audio ambiental</label>
          <label class="check"><input data-path="humanity.voice.soundboard" data-kind="bool" type="checkbox" ${h.voice.soundboard ? 'checked' : ''} /> Soundboard del servidor</label>
          <label class="check"><input data-path="humanity.voice.prosody" data-kind="bool" type="checkbox" ${h.voice.prosody ? 'checked' : ''} /> Prosodia y emoción en TTS</label>
        </div>
      </div>

      <div class="panel">
        <h2>Presencia</h2>
        <p class="hint">Cómo se muestra el bot mientras no está hablando. El estado personalizado y la actividad rotativa se combinan; «invisible» lo oculta sin apagarlo.</p>
        <div class="grid two">
          <label class="field"><span>Estado</span>
            <select data-path="presence.status" data-kind="text">
              <option value="online" ${s.presence.status === 'online' ? 'selected' : ''}>En línea</option>
              <option value="idle" ${s.presence.status === 'idle' ? 'selected' : ''}>Ausente</option>
              <option value="dnd" ${s.presence.status === 'dnd' ? 'selected' : ''}>No molestar</option>
              <option value="invisible" ${s.presence.status === 'invisible' ? 'selected' : ''}>Invisible</option>
            </select>
          </label>
          <label class="field"><span>Emoji del estado personalizado</span><input data-path="presence.customEmoji" data-kind="text" maxlength="16" value="${esc(s.presence.customEmoji)}" /></label>
          <label class="field" style="grid-column:1/-1"><span>Estado personalizado</span><input data-path="presence.customStatus" data-kind="text" maxlength="128" value="${esc(s.presence.customStatus)}" placeholder="p. ej. leyendo el chat" /></label>
        </div>
      </div>

      <div class="panel">
        <h2>Divulgación</h2>
        <p class="hint">La humanización no debe depender de ocultar que es un bot. Si alguien pregunta directamente, la respuesta honesta es la salvaguarda por defecto.</p>
        <div class="notice ${h.disclosure.honestWhenAsked ? 'warn' : 'error'}"><b>Salvaguarda:</b> ${h.disclosure.honestWhenAsked ? 'mantén activa la respuesta honesta. Puedes elegir cómo decirlo, pero no obligar a mentir.' : 'la honestidad está desactivada. Revisa este ajuste antes de usar iniciativa o relación: ocultar la naturaleza de bot puede ser engañoso.'}</div>
        <div class="grid two">
          <label class="check"><input data-path="humanity.disclosure.honestWhenAsked" data-kind="bool" type="checkbox" ${h.disclosure.honestWhenAsked ? 'checked' : ''} /> Responder con la verdad si preguntan si es un bot</label>
          <label class="check"><input data-path="humanity.disclosure.discloseProactively" data-kind="bool" type="checkbox" ${h.disclosure.discloseProactively ? 'checked' : ''} /> Divulgarse proactivamente</label>
          <label class="field" style="grid-column:1/-1"><span>Mensaje de divulgación (máx. 500)</span><textarea data-path="humanity.disclosure.message" data-kind="text" maxlength="500">${esc(h.disclosure.message)}</textarea></label>
        </div>
      </div>

      <div class="row">
        <button class="btn primary" type="submit">Guardar humanidad</button>
        <button class="btn ghost" type="button" data-action="humanity-reload">Recargar</button>
        <span class="hint">Cada cambio queda auditado. Los límites duros de participación, acceso y presupuesto siguen aplicándose.</span>
      </div>
    </form>
    ${presentationSection}`;
}

// ---------------------------------------------------------------- channels

async function renderConnections(main) {
  const [data, guildsData, modelsData] = await Promise.all([
    api('/api/connections'),
    api('/api/discord/guilds').catch(() => ({ guilds: [], connected: false })),
    api('/api/models').catch(() => ({ models: [], providers: [] })),
  ]);
  const ai = data.ai ?? {};
  const judge = data.judgeAi ?? {};
  const useSeparateJudge = data.useSeparateJudge === true;
  const discord = data.discord ?? {};
  const models = modelsData.models ?? [];
  const providers = modelsData.providers ?? [];
  state.models = models;
  state.providers = providers;
  const providerName = (id) => providers.find((provider) => provider.id === id)?.name ?? id;
  const modelOptionsFor = (selectedModel) => providers.map((provider) => {
    const list = models.filter((model) => model.provider === provider.id);
    if (!list.length) return '';
    return `<optgroup label="${esc(provider.name)}">${list.map((model) => `<option value="${esc(model.id)}" ${model.id === selectedModel ? 'selected' : ''}>${esc(model.name)}</option>`).join('')}</optgroup>`;
  }).join('');
  const modelOptions = modelOptionsFor(ai.model);
  const judgeModelOptions = modelOptionsFor(judge.model);
  main.innerHTML = `
    <div class="panel">
      <h2>Conexión con el bot de Discord</h2>
      <p class="hint">El token se guarda cifrado (AES-256-GCM) y nunca se devuelve. Cambiarlo requiere reiniciar el proceso. El nombre de usuario se cambia en Discord Developer Portal; aquí puedes aplicar un apodo en los servidores.</p>
      <form data-form="connections" class="stack">
        <div class="grid two">
          <label class="field"><span>Discord Client ID</span><input name="discordClientId" value="${esc(discord.clientId ?? '')}" maxlength="32" /></label>
          <label class="field"><span>Guild principal (opcional)</span><input name="discordGuildId" value="${esc(discord.guildId ?? '')}" maxlength="32" /></label>
          <label class="field"><span>Token del bot ${discord.tokenConfigured ? '(configurado)' : '(no configurado)'}</span><input name="discordToken" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true" placeholder="${discord.tokenConfigured ? '········ (dejar vacío para conservar)' : 'Token de Discord'}" /></label>
          <label class="check" style="align-self:end"><input name="discordTokenClear" type="checkbox" /> Borrar token guardado</label>
        </div>
        <div class="row">
          <span class="badge ${discord.connected ? 'good' : 'warn'}">${discord.connected ? 'Conectado' : 'Sin conexión'}</span>
          <span class="badge">${esc(discord.user?.username ?? 'sin usuario')}</span>
          <button class="btn small" type="button" data-action="test-discord">Probar token</button>
          <button class="btn small" type="button" data-action="apply-nickname">Aplicar apodo</button>
          <button class="btn small" type="button" data-action="apply-username">Cambiar username de Discord</button>
        </div>

        <h3>Conexión con la IA</h3>
        <div class="grid two">
          <label class="field"><span>Proveedor</span>
            <select name="aiProvider">
              <option value="openclaw" ${ai.provider === 'openclaw' ? 'selected' : ''}>OpenClaw (gateway compatible)</option>
              <option value="openai-compatible" ${ai.provider === 'openai-compatible' ? 'selected' : ''}>OpenAI-compatible (OpenAI, DeepSeek, Groq, Ollama, OpenRouter...)</option>
              <option value="anthropic" ${ai.provider === 'anthropic' ? 'selected' : ''}>Anthropic Messages API</option>
            </select>
          </label>
          <label class="field"><span>Base URL</span><input name="aiBaseUrl" value="${esc(ai.baseUrl ?? '')}" placeholder="https://api.openai.com" /></label>
          <label class="field" style="grid-column:1/-1"><span>Modelo</span>
            <select id="ai-model-picker"><option value="">Personalizado / escribir abajo…</option>${modelOptions}</select>
            <input name="aiModel" value="${esc(ai.model ?? '')}" placeholder="deepseek-flash, gpt-4o-mini, llama3…" />
          </label>
          <label class="field"><span>Agent ID (solo OpenClaw)</span><input name="aiAgentId" value="${esc(ai.agentId ?? 'default')}" /></label>
          <label class="field"><span>API key ${ai.apiKeyConfigured ? '(configurada)' : '(no configurada)'}</span><input name="aiKey" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true" placeholder="${ai.apiKeyConfigured ? '········ (dejar vacío para conservar)' : 'sk-...'}" /></label>
          <label class="check" style="align-self:end"><input name="aiKeyClear" type="checkbox" /> Borrar API key guardada</label>
          <label class="field"><span>Temperatura (0-2)</span><input name="aiTemperature" type="number" step="0.05" min="0" max="2" value="${Number(ai.temperature ?? 0.7).toFixed(2)}" /></label>
          <label class="field"><span>Top P (0-1)</span><input name="aiTopP" type="number" step="0.01" min="0" max="1" value="${Number(ai.topP ?? 1).toFixed(2)}" /></label>
          <label class="field"><span>Frequency penalty (-2 a 2)</span><input name="aiFrequencyPenalty" type="number" step="0.05" min="-2" max="2" value="${Number(ai.frequencyPenalty ?? 0).toFixed(2)}" /></label>
          <label class="field"><span>Presence penalty (-2 a 2)</span><input name="aiPresencePenalty" type="number" step="0.05" min="-2" max="2" value="${Number(ai.presencePenalty ?? 0).toFixed(2)}" /></label>
          <label class="field"><span>Stop (separadas por comas)</span><input name="aiStop" value="${esc((ai.stop ?? []).join(', '))}" placeholder="opcional" /></label>
          <label class="field"><span>Seed (opcional)</span><input name="aiSeed" type="number" min="0" max="2147483647" value="${ai.seed ?? ''}" placeholder="aleatorio" /></label>
          <label class="field"><span>Máximo de tokens</span><input name="aiMaxTokens" type="number" min="1" max="32000" value="${esc(ai.maxTokens ?? 1024)}" /></label>
          <label class="field"><span>Timeout (ms)</span><input name="aiTimeoutMs" type="number" min="1000" max="120000" value="${esc(ai.timeoutMs ?? 30000)}" /></label>
          <label class="field"><span>Reintentos</span><input name="aiMaxRetries" type="number" min="0" max="5" value="${esc(ai.maxRetries ?? 2)}" /></label>
          <label class="check"><input name="aiStreaming" type="checkbox" ${ai.streaming ? 'checked' : ''} /> Streaming</label>
        </div>

        <h3 style="margin-top:18px">IA de decisión (juez)</h3>
        <p class="hint">El juez solo devuelve la decisión JSON (reply/react/silent, media y voz); el modelo principal redacta la respuesta final. Si el toggle está desactivado, el juez usa la misma conexión y API key que la IA principal.</p>
        <div class="grid two">
          <label class="check" style="grid-column:1/-1">
            <input name="useSeparateJudge" type="checkbox" ${useSeparateJudge ? 'checked' : ''} />
            Usar un modelo separado para decidir
          </label>
          <label class="field"><span>Proveedor del juez</span>
            <select name="judgeProvider">
              <option value="openclaw" ${judge.provider === 'openclaw' ? 'selected' : ''}>OpenClaw (gateway compatible)</option>
              <option value="openai-compatible" ${judge.provider === 'openai-compatible' ? 'selected' : ''}>OpenAI-compatible (OpenAI, DeepSeek, Groq, Ollama, OpenRouter...)</option>
              <option value="anthropic" ${judge.provider === 'anthropic' ? 'selected' : ''}>Anthropic Messages API</option>
            </select>
          </label>
          <label class="field"><span>Base URL del juez</span><input name="judgeBaseUrl" value="${esc(judge.baseUrl ?? '')}" placeholder="https://api.openai.com" /></label>
          <label class="field" style="grid-column:1/-1"><span>Modelo del juez</span>
            <select id="judge-model-picker"><option value="">Personalizado / escribir abajo…</option>${judgeModelOptions}</select>
            <input name="judgeModel" value="${esc(judge.model ?? '')}" placeholder="deepseek-flash, gpt-4o-mini, llama3…" />
          </label>
          <label class="field"><span>API key del juez ${judge.apiKeyConfigured ? '(configurada)' : '(no configurada)'}</span><input name="judgeKey" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true" placeholder="${judge.apiKeyConfigured ? '········ (dejar vacío para conservar)' : 'sk-...'}" /></label>
          <label class="check" style="align-self:end"><input name="judgeKeyClear" type="checkbox" /> Borrar API key del juez</label>
          <label class="field"><span>Temperatura del juez (0-2)</span><input name="judgeTemperature" type="number" step="0.05" min="0" max="2" value="${Number(judge.temperature ?? 0).toFixed(2)}" /></label>
          <label class="field"><span>Máximo de tokens del juez</span><input name="judgeMaxTokens" type="number" min="1" max="32000" value="${esc(judge.maxTokens ?? 400)}" /></label>
          <label class="field"><span>Timeout del juez (ms)</span><input name="judgeTimeoutMs" type="number" min="1000" max="120000" value="${esc(judge.timeoutMs ?? 5000)}" /></label>
        </div>
        <div class="row">
          <span class="badge ${useSeparateJudge ? 'good' : 'warn'}">${useSeparateJudge ? 'juez separado' : 'comparte IA principal'}</span>
          <button class="btn small" type="button" data-action="test-ai" data-target="judge">Probar juez</button>
          <span class="hint">Prueba la conexión del juez sin gastar una respuesta completa.</span>
        </div>

        <div class="row">
          <button class="btn primary" type="submit">Guardar conexiones</button>
          <button class="btn small" type="button" data-action="test-ai">Probar IA</button>
          <span class="hint">La API key se guarda cifrada. Si el proveedor es local (Ollama) puede quedar vacía.</span>
        </div>
        <div id="connection-result"></div>
      </form>
    </div>
    <div class="panel">
      <h2>Servidores visibles</h2>
      <p class="hint">Estos son los servidores donde el bot ya está; añádelos a la whitelist en la pestaña Acceso.</p>
      <table>
        <thead><tr><th>Servidor</th><th>ID</th><th>Miembros</th><th>Mensajes</th><th>Respuestas</th></tr></thead>
        <tbody>
          ${(guildsData.guilds ?? []).map((guild) => `<tr><td>${esc(guild.name)}</td><td class="mono">${esc(guild.id)}</td><td>${guild.memberCount ?? '—'}</td><td>${Number(guild.stats?.messages ?? 0)}</td><td>${Number(guild.stats?.replies ?? 0)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Sin datos (bot desconectado)</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

async function renderAccess(main) {
  await ensureServerList();
  const [data, guildsData, usersData] = await Promise.all([
    api('/api/settings'),
    canManage() ? api('/api/discord/guilds').catch(() => ({ guilds: [] })) : { guilds: [] },
    canManage()
      ? api('/api/discord/users' + serverQuery()).catch(() => ({ users: [] }))
      : { users: [] },
  ]);
  const s = data.settings;
  const a = s.access;
  const isOwner = state.user?.role === 'owner';
  main.innerHTML = `
    <div class="panel">
      <h2>Acceso y whitelists</h2>
      <p class="hint">Solo los servidores y usuarios autorizados pueden interactuar. Los usuarios de la whitelist de DM pueden recibir y enviar mensajes con el bot por privado; los owners/admins siempre pueden. Un guild fuera de la whitelist se ignora por completo.${isOwner ? '' : ' Solo el owner puede editar la lista de owners/admin.'}</p>
      <form data-form="access" class="stack">
        <div class="grid two">
          <label class="field"><span>Política de servidores</span>
            <select data-path="access.guildPolicy" data-kind="text">
              <option value="whitelist" ${a.guildPolicy === 'whitelist' ? 'selected' : ''}>Solo whitelist</option>
              <option value="all" ${a.guildPolicy === 'all' ? 'selected' : ''}>Todos los servidores</option>
            </select>
          </label>
          <label class="field"><span>Política de DM</span>
            <select data-path="access.dmPolicy" data-kind="text">
              <option value="whitelist" ${a.dmPolicy === 'whitelist' ? 'selected' : ''}>Solo whitelist</option>
              <option value="all" ${a.dmPolicy === 'all' ? 'selected' : ''}>Todos</option>
              <option value="off" ${a.dmPolicy === 'off' ? 'selected' : ''}>Nadie (salvo admins)</option>
            </select>
          </label>
          <label class="field" style="grid-column:1/-1"><span>Servidores permitidos (IDs, uno por línea)</span><textarea data-path="access.guildWhitelist" data-kind="lines">${esc((a.guildWhitelist ?? []).join('\n'))}</textarea></label>
          <label class="field" style="grid-column:1/-1"><span>Usuarios permitidos por DM (IDs, uno por línea)</span><textarea data-path="access.dmWhitelist" data-kind="lines">${esc((a.dmWhitelist ?? []).join('\n'))}</textarea></label>
          <label class="field" style="grid-column:1/-1"><span>Canales NSFW permitidos (IDs, uno por línea — el canal debe estar marcado 18+ en Discord)</span><textarea data-path="access.nsfwChannels" data-kind="lines">${esc((a.nsfwChannels ?? []).join('\n'))}</textarea></label>
          ${isOwner ? `<label class="field"><span>Administradores de Discord (IDs, uno por línea)</span><textarea data-path="access.adminUsers" data-kind="lines">${esc((a.adminUsers ?? []).join('\n'))}</textarea></label>
          <label class="field"><span>Owners de Discord (IDs, uno por línea)</span><textarea data-path="access.ownerUsers" data-kind="lines">${esc((a.ownerUsers ?? []).join('\n'))}</textarea></label>` : ''}
        </div>
        <div class="row"><button class="btn primary" type="submit">Guardar acceso</button></div>
      </form>
    </div>
    <div class="panel">
      <h2>Servidores conocidos</h2>
      <div class="row">
        ${(guildsData.guilds ?? []).map((guild) => `<button class="btn small" data-action="add-guild" data-id="${esc(guild.id)}">+ ${esc(guild.name)}</button>`).join('') || '<span class="empty">Sin servidores en caché</span>'}
      </div>
    </div>
    <div class="panel">
      <h2>Usuarios conocidos</h2>
      <p class="hint">Aparecen cuando el bot los ha visto. Copia el ID o añádelo a la whitelist/administradores.</p>
      <table>
        <thead><tr><th>Usuario</th><th>ID</th><th></th></tr></thead>
        <tbody>
          ${(usersData.users ?? []).slice(0, 100).map((user) => `<tr><td>${esc(user.username)}</td><td class="mono">${esc(user.id)}</td><td class="actions"><button class="btn small" data-action="add-dm-user" data-id="${esc(user.id)}">+ DM</button>${isOwner ? `<button class="btn small" data-action="add-admin-user" data-id="${esc(user.id)}">+ Admin</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Sin usuarios todavía</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

async function renderDms(main) {
  const data = await api('/api/dms');
  const conversations = data.conversations ?? [];
  const selected =
    conversations.find((conversation) => conversation.channelId === state.dmChannelId)?.channelId ??
    conversations[0]?.channelId ??
    '';
  state.dmChannelId = selected;
  const unapproved = conversations.filter(
    (conversation) => conversation.partnerId && !conversation.allowed,
  );
  main.innerHTML = `
    <div class="panel">
      <h2>Mensajes directos</h2>
      <p class="hint">Supervisión de solo lectura. Política actual: <strong>${esc(data.dmPolicy ?? '—')}</strong>. Puedes autorizar a una persona o quitarle el permiso sin salir de aquí.</p>
      <form data-form="dm-allow" class="inline chat-filter">
        <label class="field"><span>Autorizar MD por ID de usuario</span><input name="userId" inputmode="numeric" pattern="[0-9]{10,25}" title="Solo números, entre 10 y 25 dígitos" placeholder="ID de usuario de Discord" required /></label>
        <button class="btn small primary" type="submit">Permitir MD</button>
      </form>
      ${unapproved.length ? `<div class="notice warn">Hay ${unapproved.length} conversación(es) con personas que ya no tienen permiso de DM. Revisa que nada raro haya pasado.</div>` : ''}
      <div class="dm-layout">
        <div class="dm-list">
          ${conversations.map((conversation) => `<button class="dm-row ${conversation.channelId === selected ? 'active' : ''}" data-action="dm-open" data-id="${esc(conversation.channelId)}">
            <div class="dm-row-top"><strong>${esc(conversation.partnerDisplayName || conversation.partnerUsername || conversation.partnerName || conversation.partnerId || 'Desconocido')}</strong><span class="pill ${conversation.allowed ? 'ok' : 'warn'}">${conversation.allowed ? 'permitido' : 'sin permiso'}</span></div>
            <div class="dm-meta mono">${esc(conversation.partnerId || conversation.channelId)}</div>
            <div class="dm-meta">${fmtTime(conversation.lastAt)} · ${conversation.messages} mensajes</div>
            <div class="dm-preview">${conversation.lastRole === 'assistant' ? esc(state.identityName ?? 'Bot') + ': ' : ''}${esc(conversation.lastPreview)}</div>
          </button>`).join('') || '<div class="empty">Todavía no hay mensajes directos.</div>'}
        </div>
        <div id="dm-thread" class="dm-thread"><div class="empty">Elige una conversación.</div></div>
      </div>
    </div>`;
  if (selected) {
    await loadDmThread(selected, { force: true }).catch((error) => {
      const box = document.getElementById('dm-thread');
      if (box) box.innerHTML = `<div class="notice error">${esc(error.message || String(error))}</div>`;
    });
  }
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (state.tab === 'dms' && state.dmChannelId) {
      void loadDmThread(state.dmChannelId).catch(() => undefined);
    }
  }, 8000);
}

async function loadDmThread(channelId, options = {}) {
  const box = document.getElementById('dm-thread');
  if (!box) return;
  const [thread, data] = await Promise.all([
    api('/api/dms/' + encodeURIComponent(channelId)),
    api('/api/dms'),
  ]);
  const conversation = (data.conversations ?? []).find((entry) => entry.channelId === channelId);
  const messages = thread.messages ?? [];
  const signature = [
    channelId,
    conversation?.allowedSource ?? '',
    messages.length,
    messages[messages.length - 1]?.id ?? '',
  ].join('|');
  if (!options.force && state.dmSignature === signature && box.dataset.channel === channelId) {
    return;
  }
  state.dmSignature = signature;
  const previous = box.querySelector('.dm-messages');
  const previousScroll = previous
    ? {
        top: previous.scrollTop,
        nearBottom: previous.scrollHeight - previous.scrollTop - previous.clientHeight < 48,
      }
    : null;
  const name =
    conversation?.partnerDisplayName ||
    conversation?.partnerUsername ||
    conversation?.partnerName ||
    conversation?.partnerId ||
    channelId;
  const partnerId = conversation?.partnerId ?? '';
  box.dataset.channel = channelId;
  box.innerHTML = `
    <div class="dm-thread-head">
      <div>
        <h3>${esc(name)}</h3>
        <div class="mono dm-meta">${esc(partnerId)} · ${conversation?.messages ?? 0} mensajes</div>
      </div>
      ${conversation?.allowedSource === 'whitelist'
        ? `<button class="btn small" data-action="dm-revoke" data-id="${esc(partnerId)}">Quitar permiso</button>`
        : conversation?.allowed
          ? '<span class="pill ok">acceso permanente</span>'
          : partnerId
            ? `<button class="btn small primary" data-action="dm-allow" data-id="${esc(partnerId)}">Permitir MD</button>`
            : ''}
    </div>
    <div class="dm-messages">
      ${messages.map((message) => {
        const kind = message.kind ?? 'text';
        const body = message.body ?? message.content ?? '';
        const files = Array.isArray(message.attachments) ? message.attachments : [];
        const media = files.map((file) => {
          const url = file.url || '';
          if (file.kind === 'image' || file.kind === 'gif' || file.kind === 'sticker') {
            return `<a class="dm-attach-image" href="${esc(url)}" target="_blank" rel="noopener"><img loading="lazy" src="${esc(url)}" alt="${esc(file.name || 'imagen')}" /></a>`;
          }
          if (file.kind === 'audio') {
            return `<audio class="dm-attach-audio" controls preload="none" src="${esc(url)}"></audio>`;
          }
          if (file.kind === 'video') {
            return `<video class="dm-attach-video" controls preload="metadata" src="${esc(url)}"></video>`;
          }
          return `<a class="dm-attach-file" href="${esc(url)}" target="_blank" rel="noopener">📎 ${esc(file.name || 'archivo')}</a>`;
        }).join('');
        const item = media
          ? `${media}${body ? `<div class="dm-msg-text">${esc(body)}</div>` : ''}`
          : kind === 'voice'
          ? `<div class="dm-bubble-media"><span class="dm-voice-icon">🎙️</span><span>${esc(message.label || 'Nota de voz')}</span></div><div class="dm-msg-text">${esc(body)}</div>`
          : kind === 'image'
            ? `<div class="dm-bubble-media"><span>🖼️</span><span>${esc(message.label || 'Dibujo')}</span></div><div class="dm-msg-text">${esc(body)}</div>`
            : kind === 'poll'
              ? `<div class="dm-bubble-media"><span>📊</span><span>${esc(message.label || 'Encuesta')}</span></div><div class="dm-msg-text">${esc(body)}</div>`
              : `<div class="dm-msg-text">${esc(body)}</div>`;
        return `<div class="dm-msg ${message.role === 'assistant' ? 'bot' : 'human'} dm-${esc(kind)}">
        <div class="dm-msg-meta">${esc(message.role === 'assistant' ? (state.identityName ?? 'Bot') : message.authorName || 'Persona')} · ${fmtTime(message.createdAt)}</div>
        ${item}
      </div>`;
      }).join('') || '<div class="empty">Sin mensajes guardados.</div>'}
    </div>`;
  const messagesBox = box.querySelector('.dm-messages');
  if (messagesBox) {
    if (options.force || !previousScroll || previousScroll.nearBottom) {
      messagesBox.scrollTop = messagesBox.scrollHeight;
    } else {
      messagesBox.scrollTop = previousScroll.top;
    }
  }
}

// ------------------------------------------------------------------- chats

function uniqueFiles(files) {
  const seen = new Set();
  return files.filter((file) => {
    const key = file.url || file.name || '';
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function renderChatMedia(file) {
  const url = file.url || '';
  if (file.kind === 'image' || file.kind === 'gif' || file.kind === 'sticker') {
    return `<a class="dm-attach-image" href="${esc(url)}" target="_blank" rel="noopener"><img loading="lazy" src="${esc(url)}" alt="${esc(file.name || file.kind || 'imagen')}" /></a>`;
  }
  if (file.kind === 'audio') return `<audio class="dm-attach-audio" controls preload="none" src="${esc(url)}"></audio>`;
  if (file.kind === 'video') return `<video class="dm-attach-video" controls preload="metadata" src="${esc(url)}"></video>`;
  return `<a class="dm-attach-file" href="${esc(url)}" target="_blank" rel="noopener">📎 ${esc(file.name || 'archivo')}</a>`;
}

function chatAuthor(message) {
  return message.role === 'assistant' ? (state.identityName ?? 'Bot') : message.authorName || 'Persona';
}

function renderChatQuote(reply) {
  if (!reply) return '';
  if (!reply.found) return '<div class="chat-quote muted">↩ respondió a un mensaje que ya no está guardado</div>';
  return `<a class="chat-quote" href="#" data-action="chat-goto" data-target="${esc(reply.id)}"><b>↩ ${esc(reply.author || 'mensaje')}</b> ${esc(reply.preview)}</a>`;
}

function renderChatMessage(message) {
  const kind = message.kind ?? 'text';
  const body = message.body ?? message.content ?? '';
  const files = uniqueFiles(Array.isArray(message.attachments) ? message.attachments : []);
  const media = files.map(renderChatMedia).join('');
  const label = kind === 'voice' ? '🎙️' : kind === 'image' ? '🖼️' : kind === 'poll' ? '📊' : '';
  const text = body ? `<div class="dm-msg-text">${esc(body)}</div>` : '';
  const badge = !media && label ? `<div class="dm-bubble-media"><span>${label}</span><span>${esc(message.label || '')}</span></div>` : '';
  const isBot = message.role === 'assistant';
  const marks = [
    message.surface === 'voice' ? '🎧 voz' : '',
    message.isDm ? '✉ MD' : '',
    isBot ? `✓ entregado${message.delivery?.via ? ' (' + message.delivery.via + ')' : ''}` : '',
  ].filter(Boolean);
  return `<div class="dm-msg ${isBot ? 'bot' : 'human'} dm-${esc(kind)}" data-id="${esc(message.id)}" data-ts="${esc(message.createdAt)}">
    <div class="dm-msg-meta">${esc(chatAuthor(message))} · ${fmtTime(message.createdAt)}${marks.length ? ' · ' + esc(marks.join(' · ')) : ''}</div>
    ${renderChatQuote(message.replyTo)}${media}${badge}${text}
  </div>`;
}

function renderChatFailure(item) {
  const blocked = item.status === 'blocked';
  return `<div class="chat-event ${blocked ? 'blocked' : 'failed'}" data-ts="${esc(item.at)}">
    ${blocked ? '⛔ envío bloqueado' : '⚠ envío fallido'} · ${esc(item.action)} · ${fmtTime(item.at)}${item.error ? ' — ' + esc(item.error) : ''}
  </div>`;
}

function renderChatTimeline(messages, failures) {
  const items = [
    ...messages.map((message) => ({ at: message.createdAt, html: renderChatMessage(message) })),
    ...(failures ?? []).map((item) => ({ at: item.at, html: renderChatFailure(item) })),
  ];
  items.sort((a, b) => a.at - b.at);
  return items.map((item) => item.html).join('');
}

function chatTitle(channelId) {
  const chat = (state.chatIndex ?? {})[channelId];
  if (!chat) return channelId;
  return chat.guildName ? `${chat.name} · ${chat.guildName}` : chat.name;
}

function renderChatList(chats, selected) {
  return chats.map((chat) => `<button class="dm-row ${chat.channelId === selected ? 'active' : ''}" data-action="chat-open" data-id="${esc(chat.channelId)}">
            <div class="dm-row-top"><strong>${esc(chat.name)}</strong><span class="pill ${chat.isDm ? 'warn' : 'ok'}">${chat.isDm ? 'MD' : 'canal'}</span></div>
            <div class="dm-meta">${esc(chat.guildName ?? (chat.isDm ? 'mensaje directo' : ''))}</div>
            <div class="dm-meta">${fmtTime(chat.lastAt)} · ${chat.messages} mensajes</div>
            <div class="dm-preview">${chat.lastRole === 'assistant' ? esc(state.identityName ?? 'Bot') + ': ' : ''}${esc(chat.lastPreview)}</div>
          </button>`).join('') || '<div class="empty">No hay chats con ese filtro.</div>';
}

async function fetchChatList() {
  const filter = state.chatFilter ?? 'all';
  const search = (state.chatSearch ?? '').trim().toLowerCase();
  const params = new URLSearchParams({ limit: '300' });
  if (state.guildId) params.set('guildId', state.guildId);
  if (filter === 'dm') params.set('dmOnly', 'true');
  const data = await api('/api/chats?' + params.toString());
  let chats = data.chats ?? [];
  if (data.botName) state.identityName = data.botName;
  state.chatIndex = Object.fromEntries(chats.map((chat) => [chat.channelId, chat]));
  if (filter === 'guild') chats = chats.filter((chat) => !chat.isDm);
  if (search) {
    chats = chats.filter((chat) =>
      [chat.name, chat.guildName, chat.channelId, chat.lastPreview].some((value) => String(value ?? '').toLowerCase().includes(search)));
  }
  return chats;
}

async function renderChats(main) {
  await ensureServerList();
  const filter = state.chatFilter ?? 'all';
  const chats = await fetchChatList();
  const selected = chats.find((chat) => chat.channelId === state.chatChannelId)?.channelId ?? chats[0]?.channelId ?? '';
  state.chatChannelId = selected;
  state.chatLastSeen = 0;
  main.innerHTML = `
    <div class="panel">
      <h2>Chats</h2>
      <p class="hint">Todo lo que se habla con el bot, en servidores y por MD: texto, imágenes, GIFs, stickers, videos, notas de voz y lo que ella envía, con su estado de entrega. Solo lectura.</p>
      <form data-form="chat-global" class="inline chat-filter">
        <label class="field"><span>Buscar en todos los chats</span><input name="q" value="${esc(state.chatGlobalQuery ?? '')}" minlength="2" placeholder="texto exacto, mínimo 2 letras" /></label>
        <button class="btn small primary" type="submit">Buscar en todo</button>
        ${state.chatGlobalQuery ? '<button class="btn small" type="button" data-action="chat-global-clear">Limpiar</button>' : ''}
      </form>
      <div id="chat-global-results" class="chat-global-results"></div>
      <form data-form="chat-filter" class="inline chat-filter">
        <label class="field"><span>Filtrar la lista</span><input name="q" value="${esc(state.chatSearch ?? '')}" placeholder="nombre, servidor o texto" /></label>
        <label class="field"><span>Tipo</span>
          <select name="filter">
            <option value="all" ${filter === 'all' ? 'selected' : ''}>Todos</option>
            <option value="guild" ${filter === 'guild' ? 'selected' : ''}>Servidores</option>
            <option value="dm" ${filter === 'dm' ? 'selected' : ''}>MD</option>
          </select>
        </label>
        <button class="btn small primary" type="submit">Filtrar</button>
      </form>
      <div class="dm-layout">
        <div class="dm-list" id="chat-list">${renderChatList(chats, selected)}</div>
        <div id="chat-thread" class="dm-thread"><div class="empty">Elige un chat.</div></div>
      </div>
    </div>`;
  if (state.chatGlobalQuery) await runChatGlobalSearch(state.chatGlobalQuery).catch(() => undefined);
  if (selected) await loadChatThread(selected, { force: true }).catch((error) => {
    const box = document.getElementById('chat-thread');
    if (box) box.innerHTML = `<div class="notice error">${esc(error.message || String(error))}</div>`;
  });
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (state.tab !== 'chats' || document.hidden) return;
    void refreshChats().catch(() => undefined);
  }, 6000);
}

async function loadChatThread(channelId, options = {}) {
  const box = document.getElementById('chat-thread');
  if (!box) return;
  const query = state.chatQuery ? '&q=' + encodeURIComponent(state.chatQuery) : '';
  const thread = await api('/api/chats/' + encodeURIComponent(channelId) + '?limit=80' + query);
  const messages = thread.messages ?? [];
  box.dataset.channel = channelId;
  const exportBase = '/api/chats/' + encodeURIComponent(channelId) + '/export?format=';
  box.innerHTML = `
    <div class="dm-thread-head">
      <div><h3>${esc(chatTitle(channelId))}</h3><div class="mono dm-meta"><span id="chat-count">${messages.length}</span> mensajes cargados${thread.hasMore ? ' · hay más antiguos' : ''} · ${esc(channelId)}</div></div>
      <div class="chat-tools">
        <form data-form="chat-search" class="inline">
          <input name="q" value="${esc(state.chatQuery ?? '')}" placeholder="buscar en este chat" />
          <button class="btn small" type="submit">Buscar</button>
          ${state.chatQuery ? '<button class="btn small" type="button" data-action="chat-clear-search">Limpiar</button>' : ''}
        </form>
        <a class="btn small" href="${exportBase}txt" download>Exportar TXT</a>
        <a class="btn small" href="${exportBase}json" download>Exportar JSON</a>
      </div>
    </div>
    <div class="dm-messages" id="chat-messages">
      ${thread.hasMore ? `<button class="btn small" data-action="chat-older" data-id="${esc(channelId)}" data-before="${esc(messages[0]?.createdAt ?? '')}">Cargar mensajes anteriores</button>` : ''}
      <div id="chat-timeline">${renderChatTimeline(messages, thread.failures) || '<div class="empty">Sin mensajes guardados.</div>'}</div>
    </div>
    <button class="btn small primary chat-new-pill" id="chat-new-pill" data-action="chat-scroll-bottom" hidden></button>`;
  const list = document.getElementById('chat-messages');
  if (list) {
    list.scrollTop = list.scrollHeight;
    list.addEventListener('scroll', () => {
      const pill = document.getElementById('chat-new-pill');
      if (pill && list.scrollHeight - list.scrollTop - list.clientHeight < 48) pill.hidden = true;
    });
  }
}

/** Actualización en vivo: solo añade lo nuevo y no mueve el scroll del lector. */
async function refreshChats() {
  const channelId = state.chatChannelId;
  const list = document.getElementById('chat-list');
  if (list) {
    const chats = await fetchChatList();
    const top = list.scrollTop;
    list.innerHTML = renderChatList(chats, channelId);
    list.scrollTop = top;
  }
  if (!channelId || state.chatQuery) return;
  const timeline = document.getElementById('chat-timeline');
  const box = document.getElementById('chat-messages');
  if (!timeline || !box || document.getElementById('chat-thread')?.dataset.channel !== channelId) return;
  const thread = await api('/api/chats/' + encodeURIComponent(channelId) + '?limit=40');
  const known = new Set([...timeline.querySelectorAll('.dm-msg[data-id]')].map((node) => node.dataset.id));
  const fresh = (thread.messages ?? []).filter((message) => !known.has(message.id));
  const failureHtml = (thread.failures ?? []).map(renderChatFailure).join('');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
  const keepTop = box.scrollTop;
  timeline.querySelectorAll('.chat-event').forEach((node) => node.remove());
  if (fresh.length) {
    timeline.querySelector('.empty')?.remove();
    timeline.insertAdjacentHTML('beforeend', fresh.map(renderChatMessage).join(''));
  }
  if (failureHtml) timeline.insertAdjacentHTML('beforeend', failureHtml);
  const count = document.getElementById('chat-count');
  if (count) count.textContent = String(timeline.querySelectorAll('.dm-msg[data-id]').length);
  if (nearBottom) {
    box.scrollTop = box.scrollHeight;
  } else {
    box.scrollTop = keepTop;
    const pill = document.getElementById('chat-new-pill');
    if (pill && fresh.length) {
      state.chatPending = (state.chatPending ?? 0) + fresh.length;
      pill.textContent = `↓ ${state.chatPending} mensaje(s) nuevo(s)`;
      pill.hidden = false;
    }
  }
  if (nearBottom) state.chatPending = 0;
}

async function loadOlderChat(channelId, before, button) {
  const thread = await api('/api/chats/' + encodeURIComponent(channelId) + '?limit=80&before=' + encodeURIComponent(before) + (state.chatQuery ? '&q=' + encodeURIComponent(state.chatQuery) : ''));
  const list = document.getElementById('chat-messages');
  const timeline = document.getElementById('chat-timeline');
  if (!list || !timeline || !button) return;
  const known = new Set([...timeline.querySelectorAll('.dm-msg[data-id]')].map((node) => node.dataset.id));
  const older = (thread.messages ?? []).filter((message) => !known.has(message.id));
  const height = list.scrollHeight;
  timeline.insertAdjacentHTML('afterbegin', older.map(renderChatMessage).join(''));
  if (older.length && thread.hasMore) button.dataset.before = String(older[0].createdAt);
  else button.remove();
  list.scrollTop = list.scrollHeight - height;
}

async function runChatGlobalSearch(query, before) {
  const box = document.getElementById('chat-global-results');
  if (!box) return;
  const params = new URLSearchParams({ q: query, limit: '40' });
  if (state.guildId) params.set('guildId', state.guildId);
  if ((state.chatFilter ?? 'all') === 'dm') params.set('dmOnly', 'true');
  if (before) params.set('before', String(before));
  const data = await api('/api/chats/search?' + params.toString());
  const rows = (data.results ?? []).map((hit) => `<button class="chat-hit" data-action="chat-jump" data-id="${esc(hit.channelId)}" data-msg="${esc(hit.id)}">
      <div class="dm-meta"><b>${esc(hit.channelName)}</b>${hit.guildName ? ' · ' + esc(hit.guildName) : ''}${hit.isDm ? ' · ✉ MD' : ''} · ${esc(chatAuthor(hit))} · ${fmtTime(hit.createdAt)}</div>
      <div class="dm-msg-text">${esc(String(hit.body ?? hit.content ?? '').slice(0, 240))}</div>
    </button>`).join('');
  const more = data.hasMore && data.results?.length
    ? `<button class="btn small" data-action="chat-global-more" data-before="${esc(data.results[data.results.length - 1].createdAt)}">Más resultados</button>`
    : '';
  if (before) {
    box.querySelector('[data-action="chat-global-more"]')?.remove();
    box.insertAdjacentHTML('beforeend', rows + more);
    return;
  }
  box.innerHTML = rows
    ? `<div class="hint">${data.results.length}${data.hasMore ? '+' : ''} resultado(s) para «${esc(query)}»</div>${rows}${more}`
    : `<div class="empty">Ningún mensaje contiene «${esc(query)}».</div>`;
}

const ACTION_CATEGORIES = [
  ['', 'Todo'], ['message', 'Mensajes'], ['dm', 'MD'], ['drawing', 'Dibujos'],
  ['reaction', 'Reacciones'], ['voice', 'Voz'], ['profile', 'Perfil'], ['other', 'Otros'],
];
const ACTION_STATUS_LABEL = { ok: 'hecho', failed: 'falló', blocked: 'bloqueado' };
const ACTION_STATUS_PILL = { ok: 'ok', failed: 'bad', blocked: 'warn' };

function renderActionRows(entries) {
  return entries.map((entry) => `<tr>
      <td>${fmtTime(entry.at)}</td>
      <td><span class="pill">${esc((ACTION_CATEGORIES.find((item) => item[0] === entry.category) ?? ['', entry.category])[1])}</span></td>
      <td>${esc(entry.action)}</td>
      <td>${entry.targetName ? `<button class="btn small" data-action="activity-chat" data-id="${esc(entry.target)}">${esc(entry.targetName)}</button>` : entry.target ? `<span class="mono">${esc(entry.target)}</span>` : '—'}</td>
      <td><span class="pill ${ACTION_STATUS_PILL[entry.status] ?? ''}">${esc(ACTION_STATUS_LABEL[entry.status] ?? entry.status)}</span></td>
      <td class="actions-detail">${esc(entry.error || entry.detail || '')}</td>
    </tr>`).join('');
}

async function renderActions(main) {
  const filter = state.actionsFilter ?? { category: '', status: '', hours: '168' };
  const params = new URLSearchParams({ hours: filter.hours || '168', limit: '300' });
  if (filter.category) params.set('category', filter.category);
  if (filter.status) params.set('status', filter.status);
  const data = await api('/api/activity?' + params.toString());
  const entries = data.entries ?? [];
  const counts = data.counts ?? {};
  main.innerHTML = `
    <div class="panel">
      <h2>Lo que hizo Neisa</h2>
      <p class="hint">Todo lo que el bot ejecutó por su cuenta: mensajes a canales, MD, dibujos, reacciones y entradas a voz, con su resultado. Se actualiza solo.</p>
      <div class="grid cards actions-cards">
        ${ACTION_CATEGORIES.slice(1).map(([key, label]) => `<div class="card"><div class="label">${esc(label)}</div><div class="value">${esc(counts[key] ?? 0)}</div></div>`).join('')}
      </div>
      <form data-form="actions-filter" class="inline chat-filter">
        <label class="field"><span>Tipo</span><select name="category">${ACTION_CATEGORIES.map(([key, label]) => `<option value="${esc(key)}" ${filter.category === key ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
        <label class="field"><span>Estado</span><select name="status">
          <option value="">Todos</option>
          <option value="ok" ${filter.status === 'ok' ? 'selected' : ''}>Hecho</option>
          <option value="failed" ${filter.status === 'failed' ? 'selected' : ''}>Falló</option>
          <option value="blocked" ${filter.status === 'blocked' ? 'selected' : ''}>Bloqueado</option>
        </select></label>
        <label class="field"><span>Periodo</span><select name="hours">
          ${[['24', '24 horas'], ['168', '7 días'], ['720', '30 días'], ['2160', '90 días']].map(([value, label]) => `<option value="${value}" ${String(filter.hours) === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select></label>
        <button class="btn small primary" type="submit">Filtrar</button>
      </form>
      <div class="table-scroll"><table class="table actions-table">
        <thead><tr><th>Cuándo</th><th>Tipo</th><th>Acción</th><th>Dónde</th><th>Estado</th><th>Detalle</th></tr></thead>
        <tbody id="actions-body">${renderActionRows(entries) || '<tr><td colspan="6" class="empty">Sin actividad con ese filtro.</td></tr>'}</tbody>
      </table></div>
    </div>`;
  clearInterval(state.timer);
  state.timer = setInterval(async () => {
    if (state.tab !== 'actions' || document.hidden) return;
    const fresh = await api('/api/activity?' + params.toString()).catch(() => null);
    const body = document.getElementById('actions-body');
    if (fresh && body) body.innerHTML = renderActionRows(fresh.entries ?? []) || '<tr><td colspan="6" class="empty">Sin actividad con ese filtro.</td></tr>';
  }, 10000);
}

async function renderSecurity(main) {
  const sessionsData = await api('/api/security/sessions');
  const hasIpAllowlist = sessionsData.security?.ipAllowlistEnabled === true;
  main.innerHTML = `
    <div class="panel">
      <h2>Seguridad del dashboard</h2>
      <div class="grid cards">
        <div class="card"><div class="label">2FA</div><div class="value">${state.user?.totpEnabled ? 'Activo' : 'Inactivo'}</div><div class="sub">TOTP RFC 6238</div></div>
        <div class="card"><div class="label">Sesiones</div><div class="value">${(sessionsData.sessions ?? []).length}</div><div class="sub">activas</div></div>
        <div class="card"><div class="label">Cookies</div><div class="value">HttpOnly</div><div class="sub">SameSite=Strict</div></div>
        <div class="card"><div class="label">IP allowlist</div><div class="value">${hasIpAllowlist ? 'Activa' : 'Inactiva'}</div><div class="sub">DASHBOARD_ALLOWED_IPS</div></div>
      </div>
    </div>

    <div class="panel">
      <h2>Cambiar contraseña</h2>
      <form data-form="password" class="grid two">
        <label class="field"><span>Contraseña actual</span><input name="current" type="password" autocomplete="current-password" required /></label>
        <label class="field"><span>Nueva contraseña (mínimo 12)</span><input name="next" type="password" minlength="12" autocomplete="new-password" required /></label>
        <div style="align-self:end"><button class="btn primary" type="submit">Cambiar</button></div>
      </form>
    </div>

    <div class="panel">
      <h2>Segundo factor (TOTP)</h2>
      <p class="hint">Añade el secreto a Google Authenticator, Aegis, 1Password o similar. Se muestra una sola vez.</p>
      <div class="row">
        <button class="btn" data-action="2fa-setup" ${state.user?.totpEnabled ? 'disabled' : ''}>Iniciar configuración 2FA</button>
      </div>
      <div id="totp-box"></div>
      <div class="row" style="margin-top:12px">
        <label class="field grow"><span>Desactivar 2FA (contraseña)</span><input id="totp-disable-password" type="password" /></label>
        <button class="btn danger" data-action="2fa-disable" ${state.user?.totpEnabled ? '' : 'disabled'}>Desactivar</button>
      </div>
    </div>

    <div class="panel">
      <h2>Sesiones activas</h2>
      <table>
        <thead><tr><th>Creada</th><th>Último uso</th><th>IP</th><th></th></tr></thead>
        <tbody>
          ${(sessionsData.sessions ?? []).map((session) => `<tr><td>${fmtTime(session.createdAt)}</td><td>${fmtTime(session.lastSeen)}</td><td class="mono">${esc(session.ip ?? '—')}</td><td class="actions">${session.id === sessionsData.current ? '<span class="badge good">actual</span>' : `<button class="btn small danger" data-action="session-revoke" data-id="${esc(session.id)}">Cerrar</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Sin sesiones</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

async function renderSystem(main) {
  const data = await api('/api/system');
  const stats = data.stats ?? {};
  const backups = Array.isArray(data.backups) ? data.backups : [];
  const isOwner = state.user?.role === 'owner';
  const backupKeep = Number(data.backupKeep ?? 0);
  main.innerHTML = `
    <div class="panel system-panel">
      <div class="system-head">
        <div class="system-head-text">
          <h2>Sistema</h2>
          <p class="hint">Versión en ejecución, estado del proceso y copias de seguridad de la base de datos. Las rutas absolutas del servidor nunca se muestran.</p>
        </div>
        <div class="system-actions">
          ${isOwner
            ? `<button class="btn primary" type="button" data-action="system-backup">${icon('plus')} Crear backup</button>`
            : `<span class="badge">${icon('shield')} Solo lectura</span>`}
        </div>
      </div>
      <div class="grid cards system-cards">
        <div class="card"><div class="label">Versión</div><div class="value">v${esc(data.version ?? '—')}</div><div class="sub">build en ejecución</div></div>
        <div class="card"><div class="label">Uptime</div><div class="value">${fmtUptime(data.uptimeSeconds)}</div><div class="sub">desde el último arranque</div></div>
        <div class="card"><div class="label">Node</div><div class="value mono system-value">${esc(data.node ?? '—')}</div><div class="sub">runtime del proceso</div></div>
        <div class="card"><div class="label">Base de datos</div><div class="value">${Number(stats.messages ?? 0).toLocaleString()}</div><div class="sub">${Number(stats.facts ?? 0)} hechos · ${Number(stats.episodes ?? 0)} resúmenes</div></div>
        <div class="card"><div class="label">Copias</div><div class="value">${backups.length}</div><div class="sub">retención de ${backupKeep} copia${backupKeep === 1 ? '' : 's'}</div></div>
      </div>
      <div class="system-meta">
        <span class="chip system-path">${icon('folder')}<span class="mono">${esc(data.backupDir ?? '—')}</span></span>
        <span class="chip">${icon('users')} ${Number(stats.users ?? 0).toLocaleString()} personas</span>
        <span class="chip">${icon('channels')} ${Number(stats.channels ?? 0).toLocaleString()} canales</span>
        <span class="chip">${icon('memory')} ${Number(stats.replies ?? 0).toLocaleString()} respuestas</span>
        ${isOwner ? '' : '<span class="hint system-note">Solo el owner puede crear, descargar o borrar copias de seguridad.</span>'}
      </div>
    </div>
    <div class="panel system-panel">
      <div class="system-head">
        <div class="system-head-text">
          <h2>Copias de seguridad</h2>
          <p class="hint">Copias consistentes de SQLite. La retención se aplica automáticamente al crear una nueva.</p>
        </div>
        <span class="badge ${backups.length ? 'good' : ''}">${backups.length} copia${backups.length === 1 ? '' : 's'}</span>
      </div>
      <div class="table-scroll system-table">
        <table>
          <thead><tr><th>Archivo</th><th>Tamaño</th><th>Creada</th>${isOwner ? '<th>Acciones</th>' : ''}</tr></thead>
          <tbody>
            ${backups.map((backup) => `
              <tr>
                <td><span class="backup-name">${icon('memory')}<span class="mono">${esc(backup.name)}</span></span></td>
                <td class="backup-size">${fmtBytes(backup.bytes)}</td>
                <td class="backup-date">${fmtTime(backup.createdAt)}</td>
                ${isOwner ? `<td><div class="backup-actions"><a class="btn small" href="/api/system/backups/${encodeURIComponent(backup.name)}" download="${esc(backup.name)}">${icon('download')} Descargar</a><button class="btn small danger" type="button" data-action="system-delete" data-id="${esc(backup.name)}">${icon('trash')} Borrar</button></div></td>` : ''}
              </tr>`).join('') || `<tr><td colspan="${isOwner ? 5 : 4}" class="empty">Todavía no hay copias de seguridad.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>`;
}

async function renderChannels(main) {
  await ensureServerList();
  const data = await api('/api/channels' + serverQuery({ limit: 1_000 }));
  main.innerHTML = `
    <div class="panel">
      <h2>Política por canal</h2>
      <p class="hint"><b>social</b>: iniciativa libre y conversación casual. <b>on-topic</b>: iniciativa solo si aporta y supera un umbral alto. <b>off</b>: silencio salvo mención directa. Mostrando: <b>${esc(state.guildId ? serverLabel(state.guildId) : 'Todos los servidores')}</b>.</p>
      <table>
        <thead><tr><th>Canal</th><th>Servidor</th><th>Política</th><th>Actividad</th><th></th></tr></thead>
        <tbody>
          ${(data.channels ?? []).map((channel) => `
            <tr>
              <td class="mono">${esc(channel.name ?? channel.id)}<div class="hint mono">${esc(channel.id)}</div></td>
              <td class="mono">${esc(serverLabel(channel.guildId))}</td>
              <td>
                <select data-channel-policy="${esc(channel.id)}">
                  <option value="social" ${channel.policy === 'social' ? 'selected' : ''}>social</option>
                  <option value="on-topic" ${channel.policy === 'on-topic' ? 'selected' : ''}>on-topic</option>
                  <option value="off" ${channel.policy === 'off' ? 'selected' : ''}>off</option>
                </select>
              </td>
              <td>${channel.replies} respuestas · ${channel.chimes} proactivas · ${channel.reactions} reacciones</td>
              <td class="actions"><button class="btn small" data-action="channel-save" data-id="${esc(channel.id)}">Guardar</button></td>
            </tr>`).join('') || '<tr><td colspan="5" class="empty">Aún no hay canales registrados. Habla en Discord para que aparezcan.</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

// ------------------------------------------------------------------ memory

async function renderMemory(main) {
  await ensureServerList();
  const scope = serverQuery();
  const [factsData, episodesData, usersData] = await Promise.all([
    api('/api/memory/facts' + serverQuery({ limit: 200 })),
    api('/api/memory/episodes' + scope),
    api('/api/memory/users' + scope),
  ]);
  main.innerHTML = `
    <div class="panel">
      <h2>Buscar en la memoria</h2>
      <p class="hint">Datos de <b>${esc(state.guildId ? serverLabel(state.guildId) : 'todos los servidores')}</b>. La búsqueda y las listas respetan este filtro.</p>
      <form class="inline" data-form="memory-search">
        <label class="field"><span>Consulta híbrida (FTS + vectores + grafo)</span><input name="q" type="search" required placeholder="¿qué recuerda del server?" /></label>
        <button class="btn primary" type="submit">Buscar</button>
      </form>
      <div id="memory-results"></div>
    </div>
    <div class="panel">
      <h2>Hechos</h2>
      <p class="hint">Cada hecho tiene confianza, origen y caducidad. Borrar aquí elimina también su embedding.</p>
      <table>
        <thead><tr><th>Sujeto</th><th>Hecho</th><th>Confianza</th><th>Origen</th><th>Actualizado</th><th></th></tr></thead>
        <tbody>
          ${(factsData.facts ?? []).map((fact) => `
            <tr>
              <td>${esc(fact.subjectName ?? fact.subjectId)}</td>
              <td>${esc(fact.text)}</td>
              <td>${Math.round(fact.confidence * 100)}%</td>
              <td>${esc(fact.scope)} · ${esc(fact.source)}</td>
              <td>${fmtTime(fact.updatedAt)}</td>
              <td class="actions"><button class="btn small danger" data-action="fact-delete" data-id="${esc(fact.id)}">Borrar</button></td>
            </tr>`).join('') || '<tr><td colspan="6" class="empty">Sin hechos todavía</td></tr>'}
        </tbody>
      </table>
    </div>
    <div class="panel">
      <h2>Personas</h2>
      <table>
        <thead><tr><th>Usuario</th><th>ID</th><th>Visto</th><th>Notas</th><th></th></tr></thead>
        <tbody>
          ${(usersData.users ?? []).map((user) => `
            <tr>
              <td>${esc(user.username)}</td>
              <td class="mono">${esc(user.id)}</td>
              <td>${fmtTime(user.lastSeen)}</td>
              <td>${esc(user.notes ?? '—')}</td>
              <td class="actions">${state.user?.role === 'owner' ? `<button class="btn small danger" data-action="user-memory-delete" data-id="${esc(user.id)}">Borrar datos</button>` : ''}</td>
            </tr>`).join('') || '<tr><td colspan="5" class="empty">Sin personas registradas</td></tr>'}
        </tbody>
      </table>
    </div>
    <div class="panel">
      <h2>Resúmenes episódicos</h2>
      <table>
        <thead><tr><th>Día</th><th>Canal</th><th>Resumen</th><th>Mensajes</th></tr></thead>
        <tbody>
          ${(episodesData.episodes ?? []).map((episode) => `<tr><td>${esc(episode.day)}</td><td class="mono">${esc(episode.channelId)}</td><td>${esc(episode.summary)}</td><td>${episode.messageCount}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Sin resúmenes todavía</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

// ------------------------------------------------------------ capabilities

async function renderCapabilities(main) {
  const data = await api('/api/capabilities');
  const canReview = state.user?.role === 'admin' || state.user?.role === 'owner';
  main.innerHTML = `
    <div class="panel">
      <h2>Capacidades registradas</h2>
      <p class="hint">El código propuesto corre en un worker aislado con timeout. Solo se ejecuta si un admin lo aprueba.</p>
      <table>
        <thead><tr><th>ID</th><th>Nombre</th><th>Estado</th><th>Riesgo</th><th>Versión</th><th></th></tr></thead>
        <tbody>
          ${(data.capabilities ?? []).map((cap) => `
            <tr>
              <td class="mono">${esc(cap.id)}</td>
              <td>${esc(cap.manifest.name)}<div class="hint">${esc(cap.manifest.description)}</div></td>
              <td><span class="badge ${cap.status === 'enabled' ? 'good' : 'warn'}">${esc(cap.status)}</span></td>
              <td>${esc(cap.manifest.risk)}</td>
              <td>v${cap.version}</td>
              <td class="actions">
                <button class="btn small" data-action="cap-invoke" data-id="${esc(cap.id)}" ${cap.status !== 'enabled' ? 'disabled' : ''}>Probar</button>
                <button class="btn small" data-action="cap-toggle" data-id="${esc(cap.id)}" data-enabled="${cap.status === 'enabled' ? '0' : '1'}">${cap.status === 'enabled' ? 'Desactivar' : 'Activar'}</button>
                <button class="btn small danger" data-action="cap-rollback" data-id="${esc(cap.id)}">Revertir</button>
              </td>
            </tr>`).join('') || '<tr><td colspan="6" class="empty">Sin capacidades</td></tr>'}
        </tbody>
      </table>
    </div>

    <div class="panel">
      <h2>Propuestas pendientes</h2>
      <table>
        <thead><tr><th>Capacidad</th><th>Propuesta por</th><th>Riesgo</th><th>Permisos</th><th></th></tr></thead>
        <tbody>
          ${(data.proposals ?? []).filter((proposal) => proposal.status === 'proposed').map((proposal) => `
            <tr>
              <td class="mono">${esc(proposal.capabilityId)}<div class="hint">${esc(proposal.manifest.description)}</div></td>
              <td>${esc(proposal.proposedBy ?? '—')}</td>
              <td>${esc(proposal.manifest.risk)}</td>
              <td class="mono">${esc((proposal.manifest.permissions ?? []).join(', ') || '—')}${proposal.code ? `<details class="code-preview"><summary>Ver código antes de aprobar</summary><pre>${esc(proposal.code)}</pre></details>` : ''}</td>
              <td class="actions">
                <button class="btn small primary" data-action="cap-approve" data-id="${esc(proposal.id)}" ${canReview ? '' : 'disabled'}>Aprobar</button>
                <button class="btn small danger" data-action="cap-reject" data-id="${esc(proposal.id)}" ${canReview ? '' : 'disabled'}>Rechazar</button>
              </td>
            </tr>`).join('') || '<tr><td colspan="5" class="empty">Sin propuestas pendientes</td></tr>'}
        </tbody>
      </table>
    </div>

    <div class="panel">
      <h2>Proponer capacidad</h2>
      <p class="hint">Este formulario es la aprobación humana del ciclo de auto-extensión. El manifiesto debe declarar permisos, coste, riesgo y tests.</p>
      <form data-form="capability-propose" class="stack">
        <label class="field"><span>Manifiesto JSON</span><textarea class="tall" name="manifest">{
  "id": "example.echo",
  "name": "Eco de prueba",
  "description": "Devuelve el texto de entrada en mayúsculas.",
  "permissions": [],
  "inputs": { "text": { "type": "string", "required": true } },
  "outputs": { "text": { "type": "string", "required": true } },
  "cost": "low",
  "risk": "read-only",
  "tests": ["test/capabilities.test.ts"]
}</textarea></label>
        <label class="field"><span>Código (sandbox; recibe input y devuelve JSON)</span><textarea class="tall" name="code">return { text: String(input.text).toUpperCase() };</textarea></label>
        <button class="btn primary" type="submit">Enviar propuesta</button>
      </form>
    </div>

    <div class="panel">
      <h2>Ejecuciones recientes</h2>
      <table>
        <thead><tr><th>Capacidad</th><th>Actor</th><th>Estado</th><th>Duración</th><th>Cuándo</th><th>Error</th></tr></thead>
        <tbody>
          ${(data.runs ?? []).map((run) => `<tr><td class="mono">${esc(run.capabilityId)}</td><td>${esc(run.actor ?? '—')}</td><td><span class="badge ${run.ok ? 'good' : 'bad'}">${run.ok ? 'ok' : 'error'}</span></td><td>${run.ms} ms</td><td>${fmtTime(run.createdAt)}</td><td>${esc(run.error ?? '')}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Sin ejecuciones</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

// ------------------------------------------------------------------- voice

async function renderVoice(main) {
  await ensureServerList();
  const data = await api('/api/voice');
  const sessions = state.guildId
    ? (data.sessions ?? []).filter((session) => session.guildId === state.guildId)
    : (data.sessions ?? []);
  const defaultGuildId = sessions[0]?.guildId ?? '';
  main.innerHTML = `
    <div class="panel">
      <h2>Voz</h2>
      <p class="hint">Stack open source: <b>Piper</b> (TTS) + <b>whisper.cpp</b> (STT) + ffmpeg. El agente puede entrar, hablar, escuchar, poner música local y soundboard con sus herramientas de voz. Guía: <a href="https://github.com/leriart/Karakord/blob/main/docs/VOZ.md" target="_blank" rel="noreferrer">docs/VOZ.md</a>.</p>
      <div class="grid cards">
        <div class="card"><div class="label">Disponible</div><div class="value">${data.available ? 'Sí' : 'No'}</div><div class="sub">TTS ${data.tts?.enabled ? 'on' : 'off'} · STT ${data.stt?.enabled ? 'on' : 'off'}</div></div>
        <div class="card"><div class="label">TTS</div><div class="value">${esc(data.tts?.provider ?? 'none')}</div><div class="sub">${esc(data.tts?.voice ?? '')} · ${data.tts?.enabled ? 'activo' : 'inactivo'}</div></div>
        <div class="card"><div class="label">STT</div><div class="value">${esc(data.stt?.provider ?? 'none')}</div><div class="sub">${esc(data.stt?.language ?? '')} · ${data.stt?.enabled ? 'activo' : 'inactivo'}</div></div>
        <div class="card"><div class="label">Sesiones</div><div class="value">${sessions.length}</div><div class="sub">${esc(state.guildId ? serverLabel(state.guildId) : 'canales conectados')}</div></div>
      </div>
      <h3>Probar TTS</h3>
      <form data-form="voice-test" class="inline">
        <label class="field"><span>Texto</span><input name="text" value="Hola, soy el bot. Esta es una prueba de voz." maxlength="500" required /></label>
        <label class="check"><input name="speak" type="checkbox" /> Reproducir en el canal conectado</label>
        <label class="field"><span>Servidor de voz</span><select name="guildId">${sessions.map((session) => `<option value="${esc(session.guildId)}" ${session.guildId === defaultGuildId ? 'selected' : ''}>${esc(serverLabel(session.guildId, session.guildId))}</option>`).join('') || '<option value="">Sin sesión conectada</option>'}</select></label>
        <button class="btn primary" type="submit">Generar audio</button>
      </form>
    </div>
    <div class="panel">
      <h2>Sesiones activas</h2>
      <table>
        <thead><tr><th>Servidor</th><th>Canal</th><th>Desde</th><th>Reproduciendo</th><th>Escuchando</th><th>Procesando</th><th></th></tr></thead>
        <tbody>
          ${sessions.map((session) => `<tr><td class="mono">${esc(serverLabel(session.guildId, session.guildId))}</td><td class="mono">${esc(session.channelId)}</td><td>${fmtTime(session.startedAt)}</td><td>${session.playing ? 'sí' : 'no'}</td><td>${session.listening ? 'sí' : 'no'}</td><td>${session.processing}</td><td class="actions"><button class="btn small danger" data-action="voice-leave" data-id="${esc(session.guildId)}">Salir</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">El bot no está en ningún canal de voz</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

// -------------------------------------------------------------------- logs

async function renderLogs(main) {
  const data = await api('/api/logs?limit=250&level=0');
  const logs = data.logs ?? [];
  main.innerHTML = `
    <div class="panel">
      <div class="row">
        <h2 style="flex:1">Logs recientes</h2>
        <button class="btn small" data-action="logs-refresh">Actualizar</button>
      </div>
      <div class="log-list">
        ${logs.map((log) => `<div class="log"><span class="t">${esc(new Date(log.time).toLocaleTimeString())}</span><span class="l ${esc(log.levelName)}">${esc(log.levelName)}</span><span class="m">${esc(log.message)} ${esc(Object.keys(log.fields ?? {}).length ? JSON.stringify(log.fields) : '')}</span></div>`).join('') || '<div class="empty">Sin logs</div>'}
      </div>
    </div>`;
}

// -------------------------------------------------------------- playground

function renderPlayground(main) {
  main.innerHTML = `
    <div class="panel">
      <h2>Playground</h2>
      <p class="hint">Habla con el bot sin tocar Discord. Usa la sesión del dashboard; no se publica nada.</p>
      <div class="chat">
        <div class="messages" id="chat-messages">
          ${state.chat.map((message) => `<div class="msg ${message.role === 'user' ? 'user' : 'bot'}"><span class="meta">${message.role === 'user' ? 'tú' : esc(state.identityName ?? 'Bot')} · ${fmtTime(message.at)}</span>${esc(message.text)}</div>`).join('') || '<div class="empty">Aún no hay mensajes.</div>'}
        </div>
        <form data-form="playground" class="inline">
          <label class="field"><span>Mensaje</span><input name="message" placeholder="Hola, ¿qué recuerdas de mí?" required maxlength="2000" /></label>
          <button class="btn primary" type="submit">Enviar</button>
        </form>
      </div>
    </div>`;
}

// ------------------------------------------------------------------- audit

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\n\r;]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
  return text;
}

function auditCsv(rows) {
  const header = ['Cuándo', 'Actor', 'Acción', 'Objetivo', 'Detalle', 'IP'];
  const lines = [header, ...rows.map((entry) => [
    entry.createdAt ? fmtTime(entry.createdAt) : '',
    entry.actor ?? '',
    entry.action ?? '',
    entry.target ?? '',
    entry.detail ? JSON.stringify(entry.detail) : '',
    entry.ip ?? '',
  ])];
  return '\ufeff' + lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
}

async function renderAudit(main) {
  const filter = state.auditFilter ?? {};
  const params = new URLSearchParams();
  params.set('limit', '200');
  if (filter.q) params.set('q', filter.q);
  if (filter.actor) params.set('actor', filter.actor);
  if (filter.action) params.set('action', filter.action);
  if (filter.since) params.set('since', String(new Date(`${filter.since}T00:00:00`).getTime()));
  if (filter.until) params.set('until', String(new Date(`${filter.until}T23:59:59.999`).getTime()));
  const data = await api('/api/audit?' + params.toString());
  const rows = Array.isArray(data.audit) ? data.audit : [];
  state.auditRows = rows;
  main.innerHTML = `
    <div class="panel">
      <div class="system-head">
        <div class="system-head-text">
          <h2>Auditoría</h2>
          <p class="hint">Cada mutación del dashboard y cada aprobación de capacidad queda registrada. Filtra por texto, actor, acción o rango de fechas.</p>
        </div>
        <div class="system-actions">
          <button class="btn small" type="button" data-action="audit-export">${icon('download')} Exportar CSV</button>
        </div>
      </div>
      <form class="audit-filters" data-form="audit-filter">
        <label class="field"><span>Buscar</span><input name="q" type="search" placeholder="Texto libre" value="${esc(filter.q ?? '')}" /></label>
        <label class="field"><span>Actor</span><input name="actor" type="search" placeholder="usuario" value="${esc(filter.actor ?? '')}" /></label>
        <label class="field"><span>Acción</span><input name="action" type="search" placeholder="settings.update…" value="${esc(filter.action ?? '')}" /></label>
        <label class="field"><span>Desde</span><input name="since" type="date" value="${esc(filter.since ?? '')}" /></label>
        <label class="field"><span>Hasta</span><input name="until" type="date" value="${esc(filter.until ?? '')}" /></label>
        <div class="audit-filter-actions">
          <button class="btn small primary" type="submit">${icon('filter')} Filtrar</button>
          <button class="btn small ghost" type="button" data-action="audit-clear">Limpiar</button>
        </div>
      </form>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Cuándo</th><th>Actor</th><th>Acción</th><th>Objetivo</th><th>Detalle</th><th>IP</th></tr></thead>
          <tbody>
            ${rows.map((entry) => `<tr><td>${fmtTime(entry.createdAt)}</td><td>${esc(entry.actor ?? '—')}</td><td class="mono">${esc(entry.action)}</td><td class="mono">${esc(entry.target ?? '—')}</td><td class="mono">${esc(entry.detail ? JSON.stringify(entry.detail) : '')}</td><td class="mono">${esc(entry.ip ?? '')}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Sin eventos con estos filtros</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>`;
}

// ------------------------------------------------------------------- users

async function renderUsers(main) {
  if (state.user?.role !== 'owner') {
    main.innerHTML = '<div class="panel"><div class="notice error">Solo el owner puede administrar usuarios.</div></div>';
    return;
  }
  const data = await api('/api/users');
  main.innerHTML = `
    <div class="panel">
      <h2>Usuarios del dashboard</h2>
      <table>
        <thead><tr><th>Usuario</th><th>Rol</th><th>Creado</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          ${(data.users ?? []).map((user) => `<tr><td>${esc(user.username)}</td><td>${esc(user.role)}</td><td>${fmtTime(user.createdAt)}</td><td><span class="badge ${user.disabled ? 'bad' : 'good'}">${user.disabled ? 'deshabilitado' : 'activo'}</span></td><td class="actions"><button class="btn small" data-action="user-toggle" data-id="${esc(user.id)}" data-disabled="${user.disabled ? '0' : '1'}" ${user.id === state.user.id ? 'disabled' : ''}>${user.disabled ? 'Habilitar' : 'Deshabilitar'}</button></td></tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="panel">
      <h2>Crear usuario</h2>
      <form data-form="user-create" class="grid two" autocomplete="off" data-form-type="other">
        <input type="text" name="__autofill_user" autocomplete="username" tabindex="-1" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0" />
        <input type="password" name="__autofill_pass" autocomplete="new-password" tabindex="-1" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0" />
        <label class="field"><span>Usuario</span><input name="username" required minlength="3" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" readonly data-unlock data-lpignore="true" data-1p-ignore="true" /></label>
        <label class="field"><span>Contraseña (mínimo 8)</span><input name="password" type="password" required minlength="8" autocomplete="new-password" readonly data-unlock data-lpignore="true" data-1p-ignore="true" /></label>
        <label class="field"><span>Rol</span><select name="role"><option value="viewer">viewer</option><option value="admin">admin</option><option value="owner">owner</option></select></label>
        <div style="align-self:end"><button class="btn primary" type="submit">Crear</button></div>
      </form>
    </div>`;
  main.querySelectorAll('input[data-unlock]').forEach((input) => {
    input.addEventListener('focus', () => { input.readOnly = false; }, { once: true });
  });
}

// -------------------------------------------------------------- event wiring

app.addEventListener('click', async (event) => {
  const tabButton = event.target.closest('[data-tab]');
  if (tabButton) {
    setTab(tabButton.dataset.tab);
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const id = button.dataset.id;
  try {
    if (action === 'toggle-pause') {
      const next = !state.paused;
      if (next && !confirm('¿Pausar el bot? Escuchará y recordará, pero no responderá ni tomará la iniciativa.')) return;
      const data = await api('/api/control/pause', { method: 'POST', body: { paused: next } });
      state.paused = data?.paused === true;
      syncPauseControls();
      flash(state.paused ? 'KaraKord en pausa.' : 'KaraKord reanudado.');
      return;
    }
    if (action === 'insights-range') {
      const days = Number(button.dataset.days);
      if (INSIGHTS_RANGES.includes(days)) {
        state.insightsDays = days;
        await loadTab();
      }
      return;
    }
    if (action === 'jobs-filter') {
      state.jobsStatus = button.dataset.status ?? '';
      await loadTab();
      return;
    }
    if (action === 'jobs-refresh') {
      await loadTab();
      return;
    }
    if (action === 'job-cancel') {
      if (!confirm('¿Cancelar esta tarea? No se ejecutará.')) return;
      await api(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} });
      flash('Tarea cancelada.');
      await loadTab();
      return;
    }
    if (action === 'job-retry') {
      await api(`/api/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST', body: {} });
      flash('Tarea reencolada.');
      await loadTab();
      return;
    }
    if (action === 'privacy-select') {
      state.privacyUserId = id ?? '';
      await loadTab();
      return;
    }
    if (action === 'consent-toggle') {
      const previous = button.getAttribute('aria-checked') === 'true';
      const next = !previous;
      const kind = button.dataset.kind;
      button.setAttribute('aria-checked', String(next));
      try {
        await api(`/api/privacy/users/${encodeURIComponent(id)}/consent`, {
          method: 'PUT',
          body: { ...(state.guildId ? { guildId: state.guildId } : {}), [kind]: next },
        });
        flash('Consentimiento actualizado.');
      } catch (error) {
        button.setAttribute('aria-checked', String(previous));
        throw error;
      }
      return;
    }
    if (action === 'audit-clear') {
      state.auditFilter = {};
      await loadTab();
      return;
    }
    if (action === 'audit-export') {
      const csv = auditCsv(state.auditRows ?? []);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `karakord-auditoria-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      flash('CSV exportado.');
      return;
    }
    if (action === 'server-view') {
      state.guildId = id;
      setTab(button.dataset.target || 'overview');
      return;
    }
    if (action === 'server-clear') {
      state.guildId = '';
      const picker = document.getElementById('server-filter');
      if (picker) picker.value = '';
      await loadTab();
      return;
    }
    if (action === 'server-allow' || action === 'server-disallow') {
      if (action === 'server-disallow' && !confirm('¿Quitar este servidor de la whitelist? El bot dejará de responder en él.')) return;
      const fresh = await api('/api/settings');
      const current = fresh.settings?.access?.guildWhitelist ?? [];
      const next = action === 'server-allow'
        ? [...new Set([...current, id])]
        : current.filter((entry) => entry !== id);
      await api('/api/settings', { method: 'PUT', body: { access: { guildWhitelist: next } } });
      flash(action === 'server-allow' ? 'Servidor añadido a la whitelist.' : 'Servidor quitado de la whitelist.');
      await loadServerFilter();
      (await importFresh('servers'));
      return;
    }
    if (action === 'replicate-search' || action === 'replicate-refresh') {
      const taskId = button.dataset.replicateTask ?? 'image';
      const card = button.closest('[data-role-card]');
      const input = card?.querySelector(`[data-replicate-query="${taskId}"]`);
      await runReplicateQuery(taskId, input?.value ?? '', { refresh: action === 'replicate-refresh' });
      return;
    }
    if (action === 'replicate-best') {
      const taskId = button.dataset.replicateTask ?? 'image';
      const model = button.dataset.model ?? '';
      const select = document.querySelector(`[data-role-model="${taskId}"]`);
      if (!select || !model) return;
      if (![...select.options].some((option) => option.value === model)) {
        const option = document.createElement('option');
        option.value = model;
        option.textContent = model;
        select.appendChild(option);
      }
      select.value = model;
      const customInput = select.closest('[data-role-card]')?.querySelector(`[data-role-custom="${taskId}"]`);
      if (customInput) customInput.value = '';
      refreshReplicateBest(taskId);
      flash('Modelo recomendado seleccionado. Guarda las asignaciones para aplicarlo.');
      return;
    }
    if (action === 'role-test') {
      const roleId = button.dataset.role ?? '';
      const card = button.closest('[data-role-card]');
      const result = card?.querySelector(`[data-role-result="${roleId}"]`) ?? null;
      const providerId = card?.querySelector('[data-role-provider]')?.value ?? '';
      const selectedModel = card?.querySelector('[data-role-model]')?.value ?? '';
      const customModel = card?.querySelector('[data-role-custom]')?.value.trim() ?? '';
      const model = customModel || selectedModel;
      if (!providerId) {
        if (result) {
          result.className = 'role-result';
          result.textContent = 'Esta tarea hereda la conexión principal.';
        }
        return;
      }
      if (result) {
        result.className = 'role-result';
        result.textContent = 'Probando…';
      }
      button.disabled = true;
      try {
        const response = await api(`/api/providers/${encodeURIComponent(providerId)}/test`, {
          method: 'POST',
          body: model ? { model } : {},
        });
        if (result) {
          if (response?.ok) {
            result.className = 'role-result ok';
            result.textContent = `OK · ${Number(response.latencyMs ?? 0)} ms${response.model ? ` · ${response.model}` : ''}`;
          } else {
            result.className = 'role-result error';
            result.textContent = response?.error || 'No se pudo probar el modelo.';
          }
        }
      } catch (error) {
        if (result) {
          result.className = 'role-result error';
          result.textContent = error.message || String(error);
        }
        flash(error.message || String(error), 'error');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'provider-test') {
      const result = document.querySelector(`[data-provider-result="${CSS.escape(id ?? '')}"]`);
      if (result) {
        result.className = 'provider-result';
        result.textContent = 'Probando…';
      }
      button.disabled = true;
      try {
        const response = await api(`/api/providers/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} });
        if (result) {
          if (response?.ok) {
            result.className = 'provider-result ok';
            result.textContent = `OK · ${Number(response.latencyMs ?? 0)} ms${response.model ? ` · ${response.model}` : ''}`;
          } else {
            result.className = 'provider-result error';
            result.textContent = response?.error || 'No se pudo probar el proveedor.';
          }
        }
      } catch (error) {
        if (result) {
          result.className = 'provider-result error';
          result.textContent = error.message || String(error);
        }
        flash(error.message || String(error), 'error');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'provider-disconnect') {
      const provider = (state.providers ?? []).find((entry) => entry.id === id);
      const name = provider?.name ?? id;
      if (!confirm(`¿Desconectar «${name}»? Se borrará su API key y las tareas que lo usaban pasarán a heredar.`)) return;
      await api(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      delete state.providerModels[id];
      if (id === REPLICATE_PROVIDER_ID) resetReplicateCache();
      flash('Proveedor desconectado.');
      await loadTab();
      return;
    }
    if (action === 'copilot-connect') {
      stopCopilotPolling(true);
      const data = await api('/api/providers/copilot/device/start', { method: 'POST', body: {} });
      const expiresIn = Number(data?.expiresIn ?? 900);
      const interval = Number(data?.interval ?? 5);
      state.copilotFlow = {
        flowId: data?.flowId ?? '',
        userCode: data?.userCode ?? '',
        verificationUri: data?.verificationUri ?? '',
        interval: Number.isFinite(interval) && interval > 0 ? interval : 5,
        deadline: Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 900) * 1000,
      };
      if (!state.copilotFlow.flowId) throw new Error('El servidor no devolvió un flujo de autorización.');
      await loadTab();
      return;
    }
    if (action === 'copilot-copy') {
      const code = button.dataset.code || state.copilotFlow?.userCode || '';
      try {
        await navigator.clipboard.writeText(code);
        flash('Código copiado.');
      } catch {
        flash('No se pudo copiar. Selecciona el código manualmente.', 'error');
      }
      return;
    }
    if (action === 'copilot-disconnect') {
      if (!confirm('¿Desconectar GitHub Copilot? Se borrará la sesión guardada.')) return;
      const providerId = state.copilotProviderId || 'copilot';
      await api(`/api/providers/${encodeURIComponent(providerId)}`, { method: 'DELETE' });
      stopCopilotPolling(true);
      delete state.providerModels[providerId];
      flash('GitHub Copilot desconectado.');
      await loadTab();
      return;
    }
    if (action === 'use-model') {
      const catalog = state.models?.length ? state.models : (await api('/api/models')).models ?? [];
      const providers = state.providers?.length ? state.providers : (await api('/api/models')).providers ?? [];
      const model = catalog.find((entry) => entry.id === id);
      if (!model) throw new Error('Modelo no encontrado');
      const provider = providers.find((entry) => entry.id === model.provider);
      const apiProvider = provider?.api === 'anthropic' ? 'anthropic' : provider?.api === 'openclaw' ? 'openclaw' : 'openai-compatible';
      const recommended = model.recommended ?? {};
      await api('/api/connections', {
        method: 'PUT',
        body: {
          ai: {
            provider: apiProvider,
            baseUrl: model.baseUrl ?? provider?.baseUrl ?? '',
            model: model.id,
            agentId: 'default',
            temperature: recommended.temperature ?? 0.7,
            topP: recommended.topP ?? 1,
            frequencyPenalty: 0,
            presencePenalty: 0,
            stop: [],
            maxTokens: recommended.maxTokens ?? 1024,
          },
        },
      });
      flash('Modelo aplicado: ' + model.name, 'ok');
      setTab('connections');
      return;
    }
    if (action === 'logout') {
      await api('/api/logout', { method: 'POST', body: {} }).catch(() => undefined);
      state.user = null;
      state.csrf = null;
      state.guildId = '';
      state.guilds = [];
      state.guildsLoaded = false;
      renderLogin();
      return;
    }
    if (action === 'channel-save') {
      const select = document.querySelector(`[data-channel-policy="${CSS.escape(id)}"]`);
      await api(`/api/channels/${encodeURIComponent(id)}`, { method: 'PUT', body: { policy: select.value } });
      flash('Política del canal guardada.');
      return;
    }
    if (action === 'fact-delete') {
      if (!confirm('¿Borrar este hecho de la memoria?')) return;
      await api(`/api/memory/facts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      flash('Hecho borrado.');
      (await importFresh('memory'));
      return;
    }
    if (action === 'user-memory-delete') {
      if (!confirm('Esto borra mensajes, hechos y relaciones de ese usuario. ¿Continuar?')) return;
      await api(`/api/memory/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (state.privacyUserId === id) state.privacyUserId = '';
      flash('Datos del usuario borrados.');
      if (state.tab === 'privacy' || state.tab === 'memory') await loadTab();
      else (await importFresh('memory'));
      return;
    }
    if (action === 'cap-toggle') {
      const enabled = button.dataset.enabled === '1';
      await api(`/api/capabilities/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`, { method: 'POST', body: {} });
      flash(enabled ? 'Capacidad activada.' : 'Capacidad desactivada.');
      (await importFresh('capabilities'));
      return;
    }
    if (action === 'cap-rollback') {
      if (!confirm('¿Revertir a la versión anterior?')) return;
      await api(`/api/capabilities/${encodeURIComponent(id)}/rollback`, { method: 'POST', body: {} });
      flash('Capacidad revertida.');
      (await importFresh('capabilities'));
      return;
    }
    if (action === 'cap-invoke') {
      const raw = prompt('Input JSON para la capacidad', '{}');
      if (raw === null) return;
      let input = {};
      try { input = JSON.parse(raw); } catch { alert('JSON inválido'); return; }
      const result = await api(`/api/capabilities/${encodeURIComponent(id)}/invoke`, { method: 'POST', body: { input } });
      alert(JSON.stringify(result, null, 2));
      (await importFresh('capabilities'));
      return;
    }
    if (action === 'cap-approve' || action === 'cap-reject') {
      await api(`/api/capabilities/proposals/${encodeURIComponent(id)}/${action === 'cap-approve' ? 'approve' : 'reject'}`, { method: 'POST', body: {} });
      flash(action === 'cap-approve' ? 'Propuesta aprobada y expuesta.' : 'Propuesta rechazada.');
      (await importFresh('capabilities'));
      return;
    }
    if (action === 'voice-leave') {
      await api('/api/voice/leave', { method: 'POST', body: { guildId: id } });
      flash('El bot salió del canal de voz.');
      (await importFresh('voice'));
      return;
    }
    if (action === 'logs-refresh') {
      (await importFresh('logs'));
      return;
    }
    if (action === 'settings-reload') {
      (await importFresh('settings'));
      return;
    }
    if (action === 'humanity-reload') {
      (await importFresh('humanity'));
      return;
    }
    if (action === 'image-ref-remove') {
      if (!confirm('¿Quitar esta imagen de referencia?')) return;
      await api(`/api/image-references/${encodeURIComponent(id)}`, { method: 'DELETE' });
      flash('Referencia eliminada.');
      const slot = document.getElementById('image-references-slot');
      if (slot) await renderImageReferences(slot);
      return;
    }
    if (action === 'self-apply') {
      const kind = button.dataset.kind === 'banner' ? 'banner' : 'avatar';
      const question = kind === 'avatar' ? '¿Usar esta imagen como foto de perfil?' : '¿Usar esta imagen como banner?';
      if (!confirm(question)) return;
      try {
        await api('/api/self-presentation/apply', { method: 'POST', body: { kind, id } });
        flash(kind === 'avatar' ? 'Foto actualizada.' : 'Banner actualizado.');
      } catch (error) {
        flash(error.message || String(error), 'error');
      }
      await loadTab();
      return;
    }
    if (action === 'self-wardrobe-remove') {
      if (!confirm('¿Quitar esta imagen del armario?')) return;
      try {
        await api(`/api/self-presentation/wardrobe/${encodeURIComponent(id)}`, { method: 'DELETE' });
        flash('Imagen quitada del armario.');
      } catch (error) {
        flash(error.message || String(error), 'error');
      }
      await loadTab();
      return;
    }
    if (action === 'test-ai') {
      const box = document.getElementById('connection-result');
      const target = button.dataset.target === 'judge' ? 'judge' : 'reply';
      if (box) {
        box.innerHTML = `<div class="notice">Probando ${target === 'judge' ? 'la IA de decisión (juez)' : 'el proveedor de IA'}…</div>`;
      }
      try {
        const data = await api('/api/connections/test/ai', { method: 'POST', body: { target } });
        if (box) box.innerHTML = `<div class="notice ok">OK · ${esc(data.model)} · ${data.latencyMs} ms · ${esc(data.text)}</div>`;
      } catch (error) {
        if (box) box.innerHTML = `<div class="notice error">${esc(error.message)}</div>`;
      }
      return;
    }
    if (action === 'test-discord') {
      const box = document.getElementById('connection-result');
      if (box) box.innerHTML = '<div class="notice">Probando el token de Discord…</div>';
      try {
        const data = await api('/api/connections/test/discord', { method: 'POST', body: {} });
        if (box) box.innerHTML = `<div class="notice ok">OK · ${esc(data.username)} (${esc(data.id)})</div>`;
      } catch (error) {
        if (box) box.innerHTML = `<div class="notice error">${esc(error.message)}</div>`;
      }
      return;
    }
    if (action === 'apply-nickname') {
      const nickname = prompt('Apodo en los servidores (vacío para quitarlo)', '');
      if (nickname === null) return;
      const data = await api('/api/connections/discord/nickname', { method: 'POST', body: { nickname } });
      const failed = (data.results ?? []).filter((row) => !row.ok);
      flash(failed.length ? `Apodo aplicado con ${failed.length} error(es).` : 'Apodo aplicado en todos los servidores.', failed.length ? 'error' : 'ok');
      return;
    }
    if (action === 'apply-username') {
      const username = prompt('Nuevo nombre de usuario de Discord (global, 2-32: letras, números, _ o .)', state.identityName ?? '');
      if (!username) return;
      const data = await api('/api/connections/discord/username', { method: 'POST', body: { username } });
      state.identityName = data.username;
      flash(`Username cambiado a ${data.username}. El cambio puede tardar en propagarse.`);
      return;
    }
    if (action === 'add-guild' || action === 'add-dm-user' || action === 'add-admin-user') {
      if (action === 'add-dm-user') {
        // Endpoint propio: valida el ID, deduplica y aplica al instante.
        await api('/api/dms/allow', { method: 'POST', body: { userId: id } });
        flash('Permiso de MD activado.');
        await loadTab();
        return;
      }
      const path = action === 'add-guild' ? 'access.guildWhitelist' : 'access.adminUsers';
      const field = document.querySelector(`[data-path="${path}"]`);
      if (!field) return;
      const current = field.value.split('\n').map((line) => line.trim()).filter(Boolean);
      if (!current.includes(id)) current.push(id);
      field.value = current.join('\n');
      flash('Añadido al formulario. Guarda para aplicar.');
      return;
    }
    if (action === 'chat-open') {
      state.chatChannelId = id;
      state.chatQuery = '';
      state.chatPending = 0;
      document.querySelectorAll('.dm-row').forEach((row) => row.classList.toggle('active', row.dataset.id === id));
      await loadChatThread(id, { force: true });
      return;
    }
    if (action === 'chat-older') {
      await loadOlderChat(id, button.dataset.before, button);
      return;
    }
    if (action === 'chat-scroll-bottom') {
      const list = document.getElementById('chat-messages');
      if (list) list.scrollTop = list.scrollHeight;
      button.hidden = true;
      state.chatPending = 0;
      return;
    }
    if (action === 'chat-goto') {
      event.preventDefault();
      const target = document.querySelector(`#chat-timeline .dm-msg[data-id="${CSS.escape(button.dataset.target || id)}"]`);
      if (!target) {
        flash('Ese mensaje es más antiguo: pulsa «Cargar mensajes anteriores».', 'warn');
        return;
      }
      target.scrollIntoView({ block: 'center' });
      target.classList.add('flash-hit');
      setTimeout(() => target.classList.remove('flash-hit'), 1600);
      return;
    }
    if (action === 'activity-chat') {
      if (!/^[0-9]{10,25}$/.test(id)) return;
      state.chatChannelId = id;
      state.chatQuery = '';
      setTab('chats');
      return;
    }
    if (action === 'chat-global-clear') {
      state.chatGlobalQuery = '';
      await loadTab();
      return;
    }
    if (action === 'chat-global-more') {
      button.disabled = true;
      await runChatGlobalSearch(state.chatGlobalQuery, button.dataset.before);
      return;
    }
    if (action === 'chat-jump') {
      state.chatChannelId = id;
      state.chatQuery = state.chatGlobalQuery ?? '';
      document.querySelectorAll('#chat-list .dm-row').forEach((row) => row.classList.toggle('active', row.dataset.id === id));
      await loadChatThread(id, { force: true });
      document.getElementById('chat-thread')?.scrollIntoView({ block: 'start' });
      return;
    }
    if (action === 'chat-clear-search') {
      state.chatQuery = '';
      await loadChatThread(state.chatChannelId, { force: true });
      return;
    }
    if (action === 'dm-open') {
      state.dmChannelId = id;
      document.querySelectorAll('.dm-row').forEach((row) => {
        row.classList.toggle('active', row.dataset.id === id);
      });
      await loadDmThread(id, { force: true });
      return;
    }
    if (action === 'dm-allow' || action === 'dm-revoke') {
      if (action === 'dm-revoke' && !confirm('¿Quitar el permiso de DM a esta persona?')) return;
      if (action === 'dm-allow') {
        await api('/api/dms/allow', { method: 'POST', body: { userId: id } });
        flash('Permiso de DM activado.');
      } else {
        await api('/api/dms/allow/' + encodeURIComponent(id), { method: 'DELETE' });
        flash('Permiso de DM retirado.');
      }
      await loadTab();
      return;
    }
    if (action === 'system-backup') {
      const original = button.innerHTML;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.innerHTML = `${icon('memory')} Creando…`;
      try {
        await api('/api/system/backup', { method: 'POST', body: {} });
        flash('Copia de seguridad creada.');
        await loadTab();
      } catch (error) {
        if (document.contains(button)) {
          button.disabled = false;
          button.removeAttribute('aria-busy');
          button.innerHTML = original;
        }
        throw error;
      }
      return;
    }
    if (action === 'system-delete') {
      if (!confirm('¿Borrar esta copia de seguridad? Esta acción no se puede deshacer.')) return;
      await api(`/api/system/backups/${encodeURIComponent(id)}`, { method: 'DELETE' });
      flash('Copia de seguridad borrada.');
      await loadTab();
      return;
    }
    if (action === 'session-revoke') {
      await api(`/api/security/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      flash('Sesión revocada.');
      (await importFresh('security'));
      return;
    }
    if (action === '2fa-setup') {
      const data = await api('/api/security/2fa/setup', { method: 'POST', body: {} });
      const box = document.getElementById('totp-box');
      if (box) {
        box.innerHTML = `
          <div class="notice" style="margin-top:12px">
            <p>Secreto: <code>${esc(data.secret)}</code></p>
            <p class="mono" style="word-break:break-all">${esc(data.uri)}</p>
          </div>
          <form data-form="2fa-enable" class="inline" style="margin-top:10px">
            <label class="field"><span>Código de 6 dígitos</span><input name="code" inputmode="numeric" maxlength="8" required /></label>
            <button class="btn primary" type="submit">Activar 2FA</button>
          </form>`;
      }
      return;
    }
    if (action === '2fa-disable') {
      const password = document.getElementById('totp-disable-password')?.value ?? '';
      await api('/api/security/2fa/disable', { method: 'POST', body: { password } });
      state.user = (await api('/api/me')).user;
      flash('2FA desactivado.');
      (await importFresh('security'));
      return;
    }
    if (action === 'user-toggle') {
      const disabled = button.dataset.disabled === '1';
      await api(`/api/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: { disabled } });
      flash(disabled ? 'Usuario deshabilitado.' : 'Usuario habilitado.');
      (await importFresh('users'));
      return;
    }
  } catch (error) {
    flash(error.message || String(error), 'error');
  }
});

app.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.form;
  try {
    if (kind === 'login') {
      const data = await api('/api/login', {
        method: 'POST',
        body: {
          username: form.username.value,
          password: form.password.value,
          code: form.code?.value || undefined,
        },
      });
      state.user = data.user;
      state.csrf = data.csrf;
      state.tab = 'overview';
      state.guildId = '';
      state.guilds = [];
      state.guildsLoaded = false;
      await loadPauseState();
      renderShell();
      await loadTab();
      return;
    }
    if (kind === 'settings') {
      await saveSettings(form);
      return;
    }
    if (kind === 'self-wardrobe-upload') {
      const file = form.querySelector('input[type="file"]')?.files?.[0];
      if (!file) throw new Error('Elige una imagen para subir.');
      const allowed = ['image/png', 'image/jpeg', 'image/webp'];
      if (!allowed.includes(file.type)) throw new Error('Formato no admitido. Usa PNG, JPEG o WEBP.');
      if (file.size > 8 * 1024 * 1024) throw new Error('La imagen supera los 8 MB.');
      const submit = form.querySelector('button[type="submit"]');
      if (submit) {
        submit.disabled = true;
        submit.setAttribute('aria-busy', 'true');
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
        const nameInput = form.querySelector('input[name="name"]');
        const name = (nameInput?.value ?? '').trim() || file.name.replace(/\.[^.]+$/, '') || 'Imagen';
        await api('/api/self-presentation/wardrobe', { method: 'POST', body: { name, data } });
        flash('Imagen añadida al armario.');
        await loadTab();
      } finally {
        if (submit && document.contains(submit)) {
          submit.disabled = false;
          submit.removeAttribute('aria-busy');
        }
      }
      return;
    }
    if (kind === 'self-status') {
      const values = new FormData(form);
      await api('/api/self-presentation/status', {
        method: 'POST',
        body: {
          status: String(values.get('status') ?? 'online'),
          text: String(values.get('text') ?? ''),
          emoji: String(values.get('emoji') ?? ''),
          activity: String(values.get('activity') ?? ''),
        },
      });
      flash('Estatus actualizado.');
      await loadTab();
      return;
    }
    if (kind === 'audit-filter') {
      const values = new FormData(form);
      state.auditFilter = {
        q: String(values.get('q') ?? '').trim(),
        actor: String(values.get('actor') ?? '').trim(),
        action: String(values.get('action') ?? '').trim(),
        since: String(values.get('since') ?? ''),
        until: String(values.get('until') ?? ''),
      };
      await loadTab();
      return;
    }
    if (kind === 'access') {
      if (!checkAccessLists(form)) return;
      await saveSettings(form);
      flash('Whitelists y administradores guardados.');
      return;
    }
    if (kind === 'chat-filter') {
      const values = new FormData(form);
      state.chatSearch = String(values.get('q') ?? '').trim();
      state.chatFilter = String(values.get('filter') ?? 'all');
      await loadTab();
      return;
    }
    if (kind === 'actions-filter') {
      const values = new FormData(form);
      state.actionsFilter = {
        category: String(values.get('category') ?? ''),
        status: String(values.get('status') ?? ''),
        hours: String(values.get('hours') ?? '168'),
      };
      await loadTab();
      return;
    }
    if (kind === 'chat-global') {
      const term = String(new FormData(form).get('q') ?? '').trim();
      if (term.length < 2) {
        flash('Escribe al menos 2 caracteres para buscar.', 'warn');
        return;
      }
      state.chatGlobalQuery = term;
      await runChatGlobalSearch(term);
      return;
    }
    if (kind === 'chat-search') {
      state.chatQuery = String(new FormData(form).get('q') ?? '').trim();
      await loadChatThread(state.chatChannelId, { force: true });
      return;
    }
    if (kind === 'dm-allow') {
      const userId = form.userId.value.trim();
      if (!/^[0-9]{10,25}$/.test(userId)) {
        flash('ID no válido: debe tener solo números, entre 10 y 25 dígitos.', 'error');
        return;
      }
      const result = await api('/api/dms/allow', { method: 'POST', body: { userId } });
      flash(result.alreadyAllowed ? 'Ese ID ya estaba en la whitelist de MD.' : 'Permiso de MD activado.', result.alreadyAllowed ? 'warn' : 'ok');
      await loadTab();
      return;
    }
    if (kind === 'guild-persona') {
      const guildId = form.dataset.guild;
      const body = {
        guildId,
        nickname: form.personaNickname.value.trim(),
        tone: form.personaTone.value.trim(),
        systemPrompt: form.personaSystemPrompt.value.trim(),
        ...(form.personaLanguage.value ? { language: form.personaLanguage.value } : {}),
        ...(form.personaName.value.trim() ? { name: form.personaName.value.trim() } : {}),
      };
      await api('/api/guild-persona', { method: 'PUT', body });
      flash('Persona del servidor guardada y auditada.');
      return;
    }
    if (kind === 'connections') {
      const body = {
        useSeparateJudge: form.useSeparateJudge.checked,
        ai: {
          provider: form.aiProvider.value,
          baseUrl: form.aiBaseUrl.value.trim(),
          model: form.aiModel.value.trim(),
          agentId: form.aiAgentId.value.trim() || 'default',
          temperature: Number(form.aiTemperature.value),
          topP: Number(form.aiTopP.value),
          frequencyPenalty: Number(form.aiFrequencyPenalty.value),
          presencePenalty: Number(form.aiPresencePenalty.value),
          stop: form.aiStop.value.split(',').map((s) => s.trim()).filter(Boolean),
          seed: form.aiSeed.value ? Number(form.aiSeed.value) : undefined,
          maxTokens: Number(form.aiMaxTokens.value),
          timeoutMs: Number(form.aiTimeoutMs.value),
          maxRetries: Number(form.aiMaxRetries.value),
          streaming: form.aiStreaming.checked,
        },
        judgeAi: {
          provider: form.judgeProvider.value,
          baseUrl: form.judgeBaseUrl.value.trim(),
          model: form.judgeModel.value.trim(),
          temperature: Number(form.judgeTemperature.value),
          maxTokens: Number(form.judgeMaxTokens.value),
          timeoutMs: Number(form.judgeTimeoutMs.value),
        },
        discord: {
          clientId: form.discordClientId.value.trim(),
          guildId: form.discordGuildId.value.trim(),
        },
      };
      if (form.aiKey.value) {
        body.ai.apiKey = form.aiKey.value;
        body.ai.apiKeyAction = 'set';
      }
      if (form.aiKeyClear.checked) body.ai.apiKeyAction = 'clear';
      if (form.judgeKey.value) {
        body.judgeAi.apiKey = form.judgeKey.value;
        body.judgeAi.apiKeyAction = 'set';
      }
      if (form.judgeKeyClear.checked) body.judgeAi.apiKeyAction = 'clear';
      if (form.discordToken.value) {
        body.discord.token = form.discordToken.value;
        body.discord.tokenAction = 'set';
      }
      if (form.discordTokenClear.checked) body.discord.tokenAction = 'clear';
      const result = await api('/api/connections', { method: 'PUT', body });
      flash(
        result.restartRequired
          ? 'Conexiones guardadas. El token de Discord cambió: reinicia el proceso para aplicar.'
          : 'Conexiones guardadas.',
        result.restartRequired ? 'warn' : 'ok',
      );
      return;
    }
    if (kind === 'model-roles') {
      const changes = {};
      for (const [taskId, label] of MODEL_TASKS) {
        const providerSelect = form.querySelector(`[data-role-provider="${taskId}"]`);
        const modelSelect = form.querySelector(`[data-role-model="${taskId}"]`);
        const customInput = form.querySelector(`[data-role-custom="${taskId}"]`);
        const provider = providerSelect?.value ?? '';
        const model = provider ? (customInput?.value.trim() || modelSelect?.value || '') : '';
        if (provider && !model) {
          throw new Error(`Elige un modelo para «${label}» o escribe su ID exacto.`);
        }
        const previous = state.providerRoles[taskId] ?? { provider: '', model: '' };
        if (provider !== previous.provider || model !== previous.model) {
          changes[taskId] = { provider, model };
        }
      }
      if (Object.keys(changes).length === 0) {
        flash('No hay cambios que guardar.');
        return;
      }
      const response = await api('/api/model-roles', { method: 'PUT', body: { roles: changes } });
      if (response?.roles) {
        state.providerRoles = {};
        for (const [taskId] of MODEL_TASKS) {
          const role = response.roles[taskId] ?? {};
          state.providerRoles[taskId] = { provider: role.provider ?? '', model: role.model ?? '' };
        }
      }
      flash('Asignaciones de modelos guardadas.');
      await loadTab();
      return;
    }
    if (kind === 'provider-save') {
      const providerId = form.dataset.providerId;
      const body = { baseUrl: form.elements.baseUrl?.value.trim() ?? '' };
      const apiKeyField = form.elements.apiKey;
      if (apiKeyField && apiKeyField.value.trim()) {
        body.apiKey = apiKeyField.value.trim();
        body.apiKeyAction = 'set';
      }
      const response = await api(`/api/providers/${encodeURIComponent(providerId)}`, { method: 'PUT', body });
      if (apiKeyField) apiKeyField.value = '';
      delete state.providerModels[providerId];
      if (providerId === REPLICATE_PROVIDER_ID) resetReplicateCache();
      state.providerData = response;
      flash('Proveedor guardado.');
      await loadTab();
      return;
    }
    if (kind === 'password') {
      await api('/api/security/password', {
        method: 'POST',
        body: { current: form.current.value, next: form.next.value },
      });
      state.user = null;
      state.csrf = null;
      renderLogin('Contraseña cambiada. Vuelve a iniciar sesión.');
      return;
    }
    if (kind === '2fa-enable') {
      await api('/api/security/2fa/enable', { method: 'POST', body: { code: form.code.value } });
      state.user = (await api('/api/me')).user;
      flash('2FA activado.');
      (await importFresh('security'));
      return;
    }
    if (kind === 'memory-search') {
      const query = form.q.value.trim();
      if (!query) return;
      const out = document.getElementById('memory-results');
      out.innerHTML = '<div class="empty">Buscando…</div>';
      const data = await api(`/api/memory/search?q=${encodeURIComponent(query)}&limit=10${state.guildId ? `&guildId=${encodeURIComponent(state.guildId)}` : ''}`);
      out.innerHTML = `
        <h3>Resultados</h3>
        ${(data.hits ?? []).map((hit) => `<div class="card" style="margin-top:8px"><div class="row"><span class="badge">${esc(hit.kind)}</span><span class="badge">${Math.round(hit.score * 100)}%</span></div><div>${esc(hit.text)}</div></div>`).join('') || '<div class="empty">Sin resultados.</div>'}`;
      return;
    }
    if (kind === 'playground') {
      const message = form.message.value.trim();
      if (!message) return;
      state.chat.push({ role: 'user', text: message, at: Date.now() });
      renderPlayground(document.getElementById('main'));
      const data = await api('/api/playground', { method: 'POST', body: { message } });
      state.chat.push({ role: 'bot', text: data.text, at: Date.now() });
      renderPlayground(document.getElementById('main'));
      return;
    }
    if (kind === 'capability-propose') {
      let manifest;
      try { manifest = JSON.parse(form.manifest.value); } catch { throw new Error('El manifiesto no es JSON válido'); }
      manifest.code = form.code.value;
      await api('/api/capabilities/proposals', { method: 'POST', body: manifest });
      flash('Propuesta enviada. Revísala y apruébala abajo.');
      (await importFresh('capabilities'));
      return;
    }
    if (kind === 'voice-test') {
      const data = await api('/api/voice/test', {
        method: 'POST',
        body: { text: form.text.value, speak: form.speak.checked, guildId: form.guildId.value || undefined },
      });
      flash(`Audio generado con ${data.provider} (${data.durationMs} ms)${data.cached ? ' desde cache' : ''}.`);
      return;
    }
    if (kind === 'user-create') {
      await api('/api/users', {
        method: 'POST',
        body: { username: form.username.value, password: form.password.value, role: form.role.value },
      });
      flash('Usuario creado.');
      (await importFresh('users'));
      return;
    }
    if (kind === 'image-ref-upload') {
      const file = form.querySelector('input[type="file"]')?.files?.[0];
      if (!file) throw new Error('Elige una imagen para subir.');
      const allowed = ['image/png', 'image/jpeg', 'image/webp'];
      if (!allowed.includes(file.type)) throw new Error('Formato no admitido. Usa PNG, JPEG o WEBP.');
      if (file.size > 8 * 1024 * 1024) throw new Error('La imagen supera los 8 MB.');
      const submit = form.querySelector('button[type="submit"]');
      if (submit) {
        submit.disabled = true;
        submit.setAttribute('aria-busy', 'true');
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const data = dataUrl.slice(dataUrl.indexOf(',') + 1);
        const nameInput = form.querySelector('input[name="name"]');
        const name = (nameInput?.value ?? '').trim() || file.name.replace(/\.[^.]+$/, '') || 'Referencia';
        await api('/api/image-references', { method: 'POST', body: { name, data } });
        flash('Referencia añadida.');
        const slot = document.getElementById('image-references-slot');
        if (slot) await renderImageReferences(slot);
      } finally {
        if (submit && document.contains(submit)) {
          submit.disabled = false;
          submit.removeAttribute('aria-busy');
        }
      }
      return;
    }
  } catch (error) {
    if (!document.getElementById('flash')) renderLogin(error.message || String(error));
    else flash(error.message || String(error), 'error');
  }
});

app.addEventListener('change', async (event) => {
  const roleProvider = event.target.closest('[data-role-provider]');
  if (roleProvider) {
    await loadRoleProviderModels(roleProvider.dataset.roleProvider, roleProvider.value);
    return;
  }
  const serverPicker = event.target.closest('[data-server-filter]');
  if (serverPicker) {
    state.guildId = serverPicker.value;
    await loadTab();
    return;
  }
  const picker = event.target.closest('#ai-model-picker, #judge-model-picker');
  if (!picker) return;
  const model = (state.models ?? []).find((entry) => entry.id === picker.value);
  if (!model) return;
  const form = picker.closest('form');
  if (!form) return;
  const prefix = picker.id === 'judge-model-picker' ? 'judge' : 'ai';
  form[`${prefix}Model`].value = model.id;
  const provider = (state.providers ?? []).find((entry) => entry.id === model.provider);
  if (provider) {
    form[`${prefix}Provider`].value = provider.api === 'anthropic' ? 'anthropic' : provider.api === 'openclaw' ? 'openclaw' : 'openai-compatible';
    form[`${prefix}BaseUrl`].value = model.baseUrl ?? provider.baseUrl;
  }
  const recommended = model.recommended ?? {};
  if (recommended.temperature !== undefined) form[`${prefix}Temperature`].value = Number(recommended.temperature).toFixed(2);
  if (prefix === 'ai' && recommended.topP !== undefined) form.aiTopP.value = Number(recommended.topP).toFixed(2);
  if (recommended.maxTokens !== undefined) form[`${prefix}MaxTokens`].value = recommended.maxTokens;
  flash(`Modelo ${prefix === 'judge' ? 'del juez' : 'seleccionado'}: ${model.name}. Guarda para aplicarlo.`, 'ok');
});

async function importFresh(tab) {
  if (state.tab === tab) await loadTab();
}

// ------------------------------------------------------------------- boot

async function boot() {
  try {
    const data = await api('/api/me');
    state.user = data.user;
    state.csrf = data.csrf;
    const hash = location.hash.slice(1);
    if (TAB_META[hash]) state.tab = hash;
    await loadPauseState();
    renderShell();
    await loadTab();
  } catch {
    if (!state.user) renderLogin();
  }
}

window.addEventListener('hashchange', () => {
  if (!state.user) return;
  const tab = location.hash.slice(1);
  if (TAB_META[tab] && tab !== state.tab) setTab(tab);
});

if (!window.KaraTheme) themeApi();
bindGlobalChrome();
void boot();
