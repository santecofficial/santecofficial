// Private workspace: NEVER cache authenticated data, tickets, or documents.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(
        () =>
          new Response(
            '<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Santec Offline</title><body style="font-family:Segoe UI,Arial,sans-serif;padding:40px;text-align:center;color:#16283a;background:#f1f5f9"><h1>Santec is offline</h1><p>Reconnect to the company server and reload to view live shared tickets.</p></body></html>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          )
      )
    );
  }
});
