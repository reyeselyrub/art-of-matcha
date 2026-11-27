import type { AppConfig, Env } from '../env';
import type { Logger } from '../lib/log';
import { methodNotAllowed, notFound } from './errors';

/** Everything a route handler gets. */
export interface RequestContext {
  request: Request;
  url: URL;
  env: Env;
  config: AppConfig;
  requestId: string;
  log: Logger;
  /** Outbound fetch — injectable so tests can stand in for Square. */
  fetch: typeof fetch;
  /** Path parameters parsed from `:param` route segments. */
  params?: Record<string, string>;
}

export type Handler = (ctx: RequestContext) => Promise<Response> | Response;
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Route {
  method: Method;
  /** Exact path (e.g. "/api/health") or path with `:param` segments (e.g. "/api/orders/:orderId"). */
  path: string;
  handler: Handler;
}

function matchPath(pattern: string, actual: string): Record<string, string> | null {
  if (pattern === actual) return {};
  if (!pattern.includes(':')) return null;
  const pParts = pattern.split('/');
  const aParts = actual.split('/');
  if (pParts.length !== aParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pParts.length; i++) {
    const p = pParts[i];
    const a = aParts[i];
    if (p.startsWith(':')) {
      if (!a) return null;
      try {
        params[p.slice(1)] = decodeURIComponent(a);
      } catch {
        return null;
      }
    } else if (p !== a) {
      return null;
    }
  }
  return params;
}

export class Router {
  private routes: Route[] = [];

  add(method: Method, path: string, handler: Handler): this {
    this.routes.push({ method, path, handler });
    return this;
  }
  get = (path: string, handler: Handler) => this.add('GET', path, handler);
  post = (path: string, handler: Handler) => this.add('POST', path, handler);
  patch = (path: string, handler: Handler) => this.add('PATCH', path, handler);
  delete = (path: string, handler: Handler) => this.add('DELETE', path, handler);

  /** Finds the handler for a request, or throws a 404 / 405 ApiError. HEAD is served by GET routes. */
  resolve(method: string, path: string): Handler {
    const normalized = path.length > 1 ? path.replace(/\/+$/, '') : path;
    const matched: { route: Route; params: Record<string, string> }[] = [];
    for (const route of this.routes) {
      const params = matchPath(route.path, normalized);
      if (params) matched.push({ route, params });
    }
    if (!matched.length) throw notFound();
    const m = method === 'HEAD' ? 'GET' : method;
    const hit = matched.find((r) => r.route.method === m);
    if (!hit) throw methodNotAllowed([...new Set(matched.map((r) => r.route.method))]);
    return (ctx: RequestContext) => hit.route.handler({ ...ctx, params: hit.params });
  }
}
