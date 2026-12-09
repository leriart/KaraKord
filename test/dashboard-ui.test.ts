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

  it('no contiene IDs de Discord reales', () => {
    const files = ['dashboard/index.html', 'dashboard/app.js', 'dashboard/theme.js', 'dashboard/styles.css'];
    for (const file of files) {
      const body = read(file);
      expect(body).not.toMatch(/\b\d{17,20}\b/);
    }
  });
});
