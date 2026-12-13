import { readFile } from 'node:fs/promises';

const assets = {
  'app.js': ['app.js', 'text/javascript'],
  'ui.js': ['ui.js', 'text/javascript'],
  'pages.js': ['pages.js', 'text/javascript'],
  'styles.css': ['admin.css', 'text/css'],
  'clinic-logo.png': ['clinic-logo.png', 'image/png'],
  'commandCatalog.js': ['commandCatalog.generated.js', 'text/javascript'],
  'ai.js': ['ai.js', 'text/javascript'],
  'audio.js': ['audio.js', 'text/javascript'],
  'bi.js': ['bi.js', 'text/javascript'],
  'errorMessages.js': ['errorMessages.js', 'text/javascript'],
  'transcriptionDetails.js': ['transcriptionDetails.js', 'text/javascript'],
};

export default async function webRoutes(app) {
  const serve = (file, type) => async (_request, reply) => reply
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Referrer-Policy', 'no-referrer')
    .header('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    .type(type).send(await readFile(new URL('../../public/' + file, import.meta.url)));

  for (const [route, [file, type]] of Object.entries(assets)) app.get('/admin/' + route, serve(file, type));
  for (const route of ['/app', '/app/*']) app.get(route, serve('admin.html', 'text/html; charset=utf-8'));
  for (const route of ['/', '/admin']) app.get(route, (_request, reply) => reply.redirect('/app'));
}
