// Renders the shape on the generic mannequin in a headless Chromium. The browser
// is given only the studio's own scripts and bundled models: every other request
// is refused, and the owner's portrait is never among the files.
import { readFileSync } from 'node:fs';
import type { Likeness } from '../../shared/likeness.js';
import type { BodyShape } from '../../shared/types.js';
import { type Renderer, type View, views } from './setup.js';

const angles: Record<View, number> = { front: 0, quarter: Math.PI / 4, side: Math.PI / 2, back: Math.PI };
const origin = 'https://studio.invalid';

export function templateRenderer(executablePath: string, files: Record<string, string>): Renderer {
  const generic: Record<string, string> = { ...files, '/portrait.glb': files['/mannequin.glb'] };
  return async (shape: BodyShape, likeness?: Likeness) => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader', '--use-gl=swiftshader', '--disable-dev-shm-usage'], timeout: 30_000 });
    try {
      const page = await browser.newPage({ viewport: { width: 480, height: 704 }, serviceWorkers: 'block' });
      page.setDefaultTimeout(30_000);
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || !Object.hasOwn(generic, url.pathname)) return route.abort();
        if (url.pathname !== '/') return route.fulfill({ path: generic[url.pathname] });
        const html = readFileSync(generic['/'], 'utf8')
          .replace(/<script type="module".*?<\/script>/, '')
          .replace('</head>', '<style>#viewport{width:480px!important;height:704px!important}</style></head>');
        return route.fulfill({ contentType: 'text/html', body: html });
      });
      await page.goto(origin + '/');
      const images = {} as Record<View, string>;
      for (const view of views) {
        images[view] = await page.evaluate(
          async ({ shape: next, angle, detail }) => {
            const path = '/client/viewer.js';
            return (await import(path)).previewPng(next, angle, detail) as Promise<string>;
          },
          { shape, angle: angles[view], detail: likeness },
        );
      }
      return images;
    } finally {
      await browser.close();
    }
  };
}
