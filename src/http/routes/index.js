import { AdaptiveRenderQueue } from '../../queue/render-queue.js';
import { createApiPolicyMiddleware } from '../policy.js';
import { registerSelfAccountRoutes } from './account.js';
import { registerAccountRoutes } from './accounts.js';
import { registerAdminUserRoutes } from './admin-users.js';
import { registerAdminRoutes } from './admin.js';
import { registerProtectedAuthRoutes, registerPublicAuthRoutes } from './auth.js';
import { registerBackupRoutes } from './backup.js';
import { registerGarenaRoutes } from './garena.js';
import { registerLibraryRoutes } from './library.js';
import { registerRenderRoutes } from './render.js';
import { registerRulesRoutes } from './rules.js';
import { registerScanRoutes } from './scan.js';

/**
 * Registers all /api/* routes behind the centralized deny-by-default API policy middleware:
 * 1. Policy lookup on canonical lowercase path (deny-by-default for unlisted /api/*).
 * 2. CSRF Origin / Sec-Fetch-Site verification (I-6).
 * 3. Authentication (401) & Admin role enforcement (403) BEFORE body parsing (I-1, I-7).
 * 4. Content-Type: application/json verification for JSON endpoints (I-6).
 * 5. Per-route body size limits (16KB default; larger limits only on explicit routes after auth) (I-7).
 * 6. Case-sensitive routers + handler-level requireAdmin() defense in depth (I-1).
 */
export function registerApiRoutes(app, ctx = {}) {
  // Centralized API policy guard (runs before all /api/* handlers)
  app.use(createApiPolicyMiddleware());

  // 1. Public & Protected Auth Routes
  registerPublicAuthRoutes(app);
  registerProtectedAuthRoutes(app);

  // 2. Self Account & Admin User Management Routes (Part II)
  registerSelfAccountRoutes(app);
  registerAdminUserRoutes(app);

  // 3. Domain Routes
  registerAccountRoutes(app, ctx);
  registerBackupRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerGarenaRoutes(app, ctx);
  if (ctx.matcher) {
    const sharedQueue =
      ctx.renderQueue ||
      new AdaptiveRenderQueue({
        runRenderJob: ctx.runRenderJob || null,
        autoStartMonitor: false,
      });
    const domainCtx = { ...ctx, renderQueue: sharedQueue };
    registerScanRoutes(app, domainCtx);
    registerLibraryRoutes(app, domainCtx);
    registerRulesRoutes(app, domainCtx);
    registerRenderRoutes(app, domainCtx);
  }
  if (typeof ctx.registerExtraRoutes === 'function') {
    ctx.registerExtraRoutes(app, ctx);
  }
}
