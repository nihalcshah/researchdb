// Serves the signed-in applications page, browser SDK, and static assets.

import express from 'express';
import { fileURLToPath } from 'node:url';

// Accept only a project origin and a browser-safe publishable key. The browser
// talks to Supabase directly, and user sessions are scoped by database policies.
export function createLiveApp({ supabaseUrl, publishableKey }) {
  let url;
  try {
    url = new URL(supabaseUrl);
  } catch {
    throw new Error('Set SUPABASE_URL to your Supabase project origin.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
      url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('SUPABASE_URL must be an HTTPS project origin or a local HTTP origin.');
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey ?? '')) {
    throw new Error('Set SUPABASE_PUBLISHABLE_KEY to a Supabase publishable key.');
  }

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', fileURLToPath(new URL('./views', import.meta.url)));
  app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));
  const supabaseScript = fileURLToPath(new URL('./umd/supabase.js', import.meta.resolve('@supabase/supabase-js')));
  app.get('/vendor/supabase.js', (_req, res) => res.sendFile(supabaseScript));
  app.get('/', (req, res) => {
    // Load the current public project configuration on each visit.
    res.set('Cache-Control', 'no-store');
    res.render('live-applications', { supabaseUrl: url.origin, publishableKey });
  });
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createLiveApp({
    supabaseUrl: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  }).listen(Number(process.env.PORT) || 3000);
}
