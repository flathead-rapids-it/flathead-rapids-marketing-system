// Lists every route the app has registered, by looking inside Express. A route added later is picked up by the
// generic preflight and roles tests with no edit to them: that is the point.
import app from '../../src/app';

export interface RouteInfo {
  method: string; // GET, POST ...
  path: string; // /people/:id
  /** A path with every :param replaced by a well-formed id that exists nowhere. */
  url: string;
}

const NOWHERE = '99999999-9999-4999-8999-999999999999';

export function listRoutes(): RouteInfo[] {
  const out: RouteInfo[] = [];
  const walk = (stack: any[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods).filter((m) => layer.route.methods[m])) {
          const path = prefix + (layer.route.path === '/' && prefix ? '' : layer.route.path);
          out.push({ method: method.toUpperCase(), path, url: path.replace(/:[A-Za-z]+/g, NOWHERE) });
        }
      } else if (layer.name === 'router' && layer.handle?.stack) {
        // Routers are mounted at "/" in this service. A router mounted at another path would need its prefix here.
        walk(layer.handle.stack, prefix);
      }
    }
  };
  walk((app as any)._router.stack, '');
  return out.filter((r) => !(r.method === 'GET' && r.path === '/health'));
}

export const routeKey = (r: RouteInfo) => `${r.method} ${r.path}`;
