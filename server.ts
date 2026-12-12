import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createAuthMiddleware, type TokenVerifier } from './src/server/middleware/auth.ts';
import { rateLimit } from './src/server/middleware/rateLimit.ts';
import { createAuthAndOrgRouter, createPublicRouter } from './src/server/routes/authAndOrgRoutes.ts';
import { createOperationsRouter } from './src/server/routes/operationsRoutes.ts';
import { createFinanceAndPlatformRouter } from './src/server/routes/financeAndPlatformRoutes.ts';
import { createReportsRouter } from './src/server/routes/reportsRoutes.ts';
import { createFieldRouter } from './src/server/routes/fieldRoutes.ts';
import { createUserRouter } from './src/server/routes/userRoutes.ts';
import { createLoanApplicationRouter } from './src/server/routes/loanApplicationRoutes.ts';
import { createReversalRouter } from './src/server/routes/reversalRoutes.ts';
import { createPeriodCloseRouter } from './src/server/routes/periodCloseRoutes.ts';
import { createFeedbackRouter } from './src/server/routes/feedbackRoutes.ts';
import { closeDb, dbDriver, initDb, pingDb } from './src/server/db/client.ts';
import { HttpError } from './src/server/db/util.ts';
import { startJobs } from './src/server/jobs.ts';
import { log, requestLogger } from './src/server/logger.ts';
import { config } from './src/server/security.ts';

dotenv.config({ quiet: true });

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export interface AppOptions {
  verifyToken?: TokenVerifier;
  /** Disable request rate limits (tests). Default: enabled. */
  rateLimits?: boolean;
}

/** Build the Express app. The database must already be initialised with initDb(). */
export function createApp(options: AppOptions = {}) {
  const app = express();
  const limits = options.rateLimits !== false;
  app.disable('x-powered-by');
  // Only trust X-Forwarded-For when actually deployed behind a known proxy (e.g. TRUST_PROXY=1).
  const trustProxy = process.env.TRUST_PROXY;
  app.set('trust proxy', trustProxy ? (/^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy) : false);

  app.use(requestLogger);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (req.path.startsWith('/api')) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      res.setHeader('Cache-Control', 'no-store');
    } else if (config.isProd) {
      res.setHeader('Content-Security-Policy', PROD_CSP);
    }
    if (config.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.use(express.json({ limit: '100kb' }));

  // Liveness: the process is up. Readiness: it can serve traffic (database reachable).
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'PROGOTI MFI Core' });
  });
  app.get('/api/ready', async (_req, res) => {
    const ok = await pingDb();
    res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'unavailable', db: ok ? dbDriver() : null });
  });

  if (limits) app.use('/api', rateLimit(300, 60_000));
  app.use('/api/public', createPublicRouter({ loginRateLimit: limits }));

  app.use('/api', createAuthMiddleware(options.verifyToken));
  app.use('/api', createAuthAndOrgRouter());
  app.use('/api', createUserRouter({ rateLimits: limits }));
  app.use('/api', createOperationsRouter());
  app.use('/api', createLoanApplicationRouter());
  app.use('/api', createReversalRouter());
  app.use('/api', createPeriodCloseRouter());
  app.use('/api', createFinanceAndPlatformRouter());
  app.use('/api', createReportsRouter());
  app.use('/api', createFeedbackRouter());
  app.use('/api', createFieldRouter());

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Global error handler: never leak stack traces.
  app.use((err: Error & { type?: string }, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    // The database's own period-lock and append-only triggers (the API normally refuses first).
    if (/period closed|is append-only/.test(String((err as { cause?: { message?: string } }).cause?.message ?? err.message))) {
      res.status(409).json({ error: 'The books for this period are closed.' });
      return;
    }
    // The database's approval-limit trigger (the API normally refuses first).
    if (/approval limit/.test(String((err as { cause?: { message?: string } }).cause?.message ?? err.message))) {
      res.status(403).json({ error: 'This loan is above the manager approval limit; an admin must approve it.' });
      return;
    }
    if (err.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body too large.' });
      return;
    }
    if (err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON body.' });
      return;
    }
    log.error('unhandled_error', { reqId: req.requestId, path: req.path, err: err.stack || String(err) });
    res.status(500).json({ error: 'Internal server error.', requestId: req.requestId });
  });

  return app;
}

async function startServer() {
  if (config.isProd && config.demoMode) {
    log.warn('security.demo_mode_in_production', { hint: 'Demo accounts and password are publicly listed.' });
  }
  await initDb();
  const stopJobs = startJobs();
  const app = createApp();

  if (!config.isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.STATIC_DIR || path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders(res, filePath) {
          const name = path.basename(filePath);
          // The service worker and manifest must be revalidated so updates reach installed apps;
          // Vite's hashed /assets/* files never change and can be cached for good.
          if (name === 'sw.js' || name.endsWith('.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
          else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          else res.setHeader('Cache-Control', 'public, max-age=3600');
        },
      }),
    );
    app.get('*', (_req, res) => {
      const indexHtml = path.resolve(distDir, 'index.html');
      res.setHeader('Cache-Control', 'no-cache');
      if (fs.existsSync(indexHtml)) res.sendFile(indexHtml);
      else res.status(404).send('Build output not found. Run npm run build first.');
    });
  }

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, '0.0.0.0', () => {
    log.info('server.listening', { port, env: process.env.NODE_ENV || 'development', db: dbDriver() });
  });

  const shutdown = (signal: string) => {
    log.info('server.shutdown', { signal });
    stopJobs();
    server.close(() => {
      closeDb().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  startServer().catch((err) => {
    log.error('server.start_failed', { err: err?.stack || String(err) });
    process.exit(1);
  });
}
