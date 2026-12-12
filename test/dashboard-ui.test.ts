import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string): string => readFileSync(file, 'utf8');

describe('dashboard UI', () => {
  it('carga theme.js antes de app.js y no usa scripts inline', () => {
    const html = read('dashboard/index.html');
    const themeIndex = html.indexOf('/theme.js');
    const appIndex = html.indexOf('/app.js');
    expect(themeIndex).toBeGreaterThan(-1);
    expect(appIndex).toBeGreaterThan(themeIndex);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
  });

  it('tiene temas claro/oscuro, acentos y accesibilidad', () => {
    const css = read('dashboard/styles.css');
    expect(css).toContain('[data-tema="oscuro"]');
    expect(css).toMatch(/\[data-acento=/);
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('focus-visible');
    expect(css).toMatch(/@media\s*\(min-width/);
    expect(css).toMatch(/@media\s*\(max-width/);
  });

  it('expone un tema persistente y respeta el sistema', () => {
    const theme = read('dashboard/theme.js');
    expect(theme).toContain('KaraTheme');
    expect(theme).toContain('localStorage');
    expect(theme).toContain('prefers-color-scheme');
  });

  it('incluye la sección Sistema y sus acciones', () => {
    const app = read('dashboard/app.js');
    const css = read('dashboard/styles.css');
    expect(app).toContain("['system', 'Sistema']");
    expect(app).toContain('renderSystem');
    expect(app).toContain('/api/system');
    expect(app).toContain('system-backup');
    expect(css).toContain('.system-');
  });

  it('incluye las pestañas Actividad, Tareas y Privacidad con sus renders', () => {
    const app = read('dashboard/app.js');
    for (const id of ['insights', 'jobs', 'privacy']) {
      expect(app).toContain(`['${id}',`);
    }
    expect(app).toContain('renderInsights');
    expect(app).toContain('renderJobs');
    expect(app).toContain('renderPrivacy');
    expect(app).toContain('TAB_GROUPS');
  });

  it('usa las rutas de control, actividad, tareas y privacidad', () => {
    const app = read('dashboard/app.js');
    for (const route of ['/api/control/pause', '/api/insights', '/api/jobs', '/api/privacy/users']) {
      expect(app).toContain(route);
    }
  });

  it('estiliza el interruptor de consentimiento y el banner de pausa', () => {
    const css = read('dashboard/styles.css');
    expect(css).toMatch(/\.switch\s*\{/);
    expect(css).toContain('.switch[aria-checked="true"]');
    expect(css).toContain('.pause-banner');
    expect(css).toContain('.status-pill.paused');
  });

  it('incluye la pestaña Modelos con roles, proveedores y GitHub Copilot', () => {
    const app = read('dashboard/app.js');
    expect(app).toContain("['models', 'Modelos']");
    expect(app).toContain('renderModels');
    expect(app).toMatch(/case 'models': await renderModels\(main\)/);
    for (const route of ['/api/providers', '/api/model-roles', '/device/start', '/device/poll']) {
      expect(app).toContain(route);
    }
    expect(app).toMatch(/ADMIN_TABS = new Set\(\[[\s\S]*?'models'/);
  });

  it('define las ocho tareas de modelo', () => {
    const app = read('dashboard/app.js');
    const tasks = [
      ['reply', 'Conversar'],
      ['judge', 'Decidir si participa'],
      ['agent', 'Agente y herramientas'],
      ['vision', 'Ver imágenes'],
      ['voice', 'Hablar en voz'],
      ['summary', 'Resúmenes y memoria'],
      ['extraction', 'Extraer recuerdos'],
      ['image', 'Generar imágenes'],
    ];
    for (const [id, label] of tasks) {
      expect(app).toContain(`['${id}', '${label}'`);
    }
  });

  it('protege las API keys y los enlaces externos', () => {
    const app = read('dashboard/app.js');
    expect(app).toContain('data-form="provider-save"');
    expect(app).toContain('name="apiKey" type="password" autocomplete="off"');
    expect(app).toContain('target="_blank" rel="noopener noreferrer"');
  });

  it('gestiona imágenes de referencia de solo owner', () => {
    const app = read('dashboard/app.js');
    for (const needle of [
      '/api/image-references',
      'data-form="image-ref-upload"',
      'data-action="image-ref-remove"',
      'accept="image/png,image/jpeg,image/webp"',
      'Generación de imágenes (solo owner)',
    ]) {
      expect(app).toContain(needle);
    }
    expect(app).not.toContain('humanity.actions.imageRequesters');
    expect(app).not.toContain('humanity.actions.imageDailyPerUser');
  });

  it('no añade atributos style en línea nuevos', () => {
    const app = read('dashboard/app.js');
    const total = (app.match(/style="/g) ?? []).length;
    expect(total).toBeLessThanOrEqual(38);
  });

  it('no contiene IDs de Discord reales', () => {
    const files = ['dashboard/index.html', 'dashboard/app.js', 'dashboard/theme.js', 'dashboard/styles.css'];
    for (const file of files) {
      const body = read(file);
      expect(body).not.toMatch(/\b\d{17,20}\b/);
    }
  });
});

describe('dashboard: cuentas de solo lectura', () => {
  const app = readFileSync(new URL('../dashboard/app.js', import.meta.url), 'utf8');

  it('oculta al visor las pestañas cuyas rutas exigen admin', () => {
    const block = /const ADMIN_TABS = new Set\(\[([\s\S]*?)\]\)/.exec(app)?.[1] ?? '';
    for (const tab of ['chats', 'actions', 'jobs', 'privacy', 'models', 'dms', 'connections', 'memory', 'logs', 'audit', 'playground']) {
      expect(block, tab).toContain(`'${tab}'`);
    }
  });

  it('deshabilita los formularios para el visor', () => {
    expect(app).toContain('function applyReadOnly(main)');
    expect(app).toContain('applyReadOnly(main);');
  });
});

describe('dashboard: Copilot en la asignación de modelos', () => {
  it('ofrece los proveedores con inicio de sesión por dispositivo entre los conectados', () => {
    const app = readFileSync(new URL('../dashboard/app.js', import.meta.url), 'utf8');
    expect(app).toContain('const connectedProviders = providers.filter((provider) => provider.connected === true);');
  });
});

describe('dashboard: chats y actividad del bot', () => {
  const app = readFileSync(new URL('../dashboard/app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../dashboard/styles.css', import.meta.url), 'utf8');

  it('registra la pestaña «Lo que hizo Neisa» y su renderizado', () => {
    expect(app).toContain("['actions', 'Lo que hizo Neisa']");
    expect(app).toContain("case 'actions': await renderActions(main); break;");
    expect(app).toContain('/api/activity?');
  });

  it('ofrece búsqueda global, exportación y citas de respuesta', () => {
    for (const needle of [
      'data-form="chat-global"',
      '/api/chats/search?',
      '/export?format=',
      'renderChatQuote',
      'chat-new-pill',
      'async function refreshChats',
    ]) {
      expect(app, needle).toContain(needle);
    }
  });

  it('la actualización en vivo no reconstruye el hilo ni pierde el scroll', () => {
    const refresh = /async function refreshChats\(\) \{[\s\S]*?\n\}\n/.exec(app)?.[0] ?? '';
    expect(refresh).toContain('insertAdjacentHTML');
    expect(refresh).not.toContain('box.innerHTML =');
    expect(refresh).toContain('keepTop');
  });

  it('valida IDs duplicados e inválidos en las whitelists', () => {
    expect(app).toContain('function checkAccessLists(form)');
    expect(app).toContain('if (!checkAccessLists(form)) return;');
    expect(app).toContain('ID no válido');
  });

  it('tiene los estilos de las piezas nuevas', () => {
    for (const cls of ['.chat-quote', '.chat-event', '.chat-hit', '.chat-new-pill', '.actions-table']) {
      expect(css, cls).toContain(cls);
    }
  });
});

describe('dashboard: presentación de Neisa', () => {
  const app = readFileSync(new URL('../dashboard/app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../dashboard/styles.css', import.meta.url), 'utf8');

  it('añade la sección dentro de Humanidad con sus controles', () => {
    for (const needle of [
      'Presentación de Neisa',
      '/api/self-presentation',
      'presence.selfExpression.enabled',
      'presence.selfExpression.minHoursBetweenImageChanges',
      'presence.selfExpression.dailyImageChanges',
      'data-action="self-apply"',
      'data-form="self-wardrobe-upload"',
      'data-form="self-status"',
    ]) {
      expect(app, needle).toContain(needle);
    }
    expect(css).toContain('.self-preview');
    expect(css).toContain('.self-figure');
  });

  it('no añade atributos style en línea nuevos', () => {
    const total = (app.match(/style="/g) ?? []).length;
    expect(total).toBeLessThanOrEqual(38);
  });
});
