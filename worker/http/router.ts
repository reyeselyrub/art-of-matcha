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
}

export type Handler = (ctx: RequestContext) => Promise<Response> | Response;
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Route {
  method: Method;
  /** Exact path, e.g. "/api/health". Add ":param" support when an endpoint needs it. */
  path: string;
  handler: Handler;
}

export class Router {
  private routes: Route[] = [];

  add(method: Method, path: string, handler: Handler): this {
    this.routes.push({ method, path, handler });
    return this;
  }
  get = (path: string, handler: Handler) => this.add('GET', path, handler);
  post = (path: string, handler: Handler) => this.add('POST', path, handler);

  /** Finds the handler for a request, or throws a 404 / 405 ApiError. HEAD is served by GET routes. */
  resolve(method: string, path: string): Handler {
    const normalized = path.length > 1 ? path.replace(/\/+$/, '') : path;
    const matches = this.routes.filter((r) => r.path === normalized);
    if (!matches.length) throw notFound();
    const m = method === 'HEAD' ? 'GET' : method;
    const hit = matches.find((r) => r.method === m);
    if (!hit) throw methodNotAllowed([...new Set(matches.map((r) => r.method))]);
    return hit.handler;
  }
}
