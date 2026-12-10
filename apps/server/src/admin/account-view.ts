import express, { type RequestHandler } from 'express';
import { ApiError } from '../shared/http.js';

// The existing dashboard is a browser-routed app. Serve its public shell and
// versioned assets for the credentialless frame used by the admin panel.
const dashboardPage = /^\/(?:login|transactions|review|add|mails|ai|settings|itr(?:\/statements\/[A-Za-z0-9_-]+)?)?\/?$/;
const dashboardAsset = /^\/assets\/[A-Za-z0-9_-]+\.(?:js|css|svg|png|webp|woff2?)$/;

export function createAccountViewRouter(webAppUrl: string) {
  const origin = new URL(webAppUrl).origin;
  const router = express.Router();
  const forward = (html: boolean): RequestHandler => async (req, res, next) => {
    if (html && req.get('sec-fetch-dest') !== 'iframe') return next();
    const url = new URL(html ? '/' : req.path, origin);
    const currentHost = req.get('host');
    if (url.host === currentHost) throw new ApiError('SERVICE_UNAVAILABLE', 'The Finobix web dashboard must be hosted separately.');
    let upstream: Response;
    try {
      upstream = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new ApiError('SERVICE_UNAVAILABLE', 'The Finobix web dashboard could not be loaded.');
    }
    const type = upstream.headers.get('content-type');
    if (!upstream.ok || !type || type.startsWith('text/html') !== html) {
      await upstream.body?.cancel();
      if (!html) return next();
      throw new ApiError('SERVICE_UNAVAILABLE', 'The Finobix web dashboard could not be loaded.');
    }
    if (html) {
      res.set('Content-Security-Policy', [
        "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:", "frame-src 'self' blob:",
        "frame-ancestors 'self'", "form-action 'self'", "base-uri 'none'", "object-src 'none'",
      ].join('; '));
    } else {
      res.set('Cache-Control', 'public, max-age=3600');
    }
    res.type(type).send(Buffer.from(await upstream.arrayBuffer()));
  };

  router.get(dashboardPage, forward(true));
  router.get(dashboardAsset, forward(false));
  return router;
}
