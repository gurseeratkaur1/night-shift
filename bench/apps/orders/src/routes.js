import * as customers from "./customers.js";
import * as orders from "./orders.js";
import * as products from "./products.js";
import * as reports from "./reports.js";
import * as sessions from "./sessions.js";

/** The first match wins, so fixed paths come before paths with an :id. */
export const routes = [
  ["GET", "/countries", customers.listCountries],
  ["POST", "/customers", customers.createCustomer],
  ["GET", "/customers/:id/orders", customers.listOrders],
  ["GET", "/customers/:id/related", customers.relatedUsers],
  ["GET", "/customers/:id/summary", customers.summary],
  ["POST", "/users", customers.createUser],
  ["POST", "/products", products.createProduct],
  ["GET", "/products/busiest", products.busiest],
  ["POST", "/orders", orders.createOrder],
  ["GET", "/orders/recent", orders.recent],
  ["GET", "/orders/:id", orders.getOrder],
  ["PATCH", "/orders/:id", orders.updateOrder],
  ["GET", "/reports/top-customers", reports.topCustomers],
  ["GET", "/export", reports.exportOrders],
  ["POST", "/sessions", sessions.createSession],
  ["GET", "/sessions", sessions.openSessions],
  ["GET", "/sessions/all", sessions.allSessions],
  ["DELETE", "/sessions/:id", sessions.revokeSession],
].map(([method, path, handler]) => ({ method, path, handler, parts: path.split("/") }));

export function findRoute(method, pathname) {
  const parts = pathname.split("/");
  for (const route of routes) {
    if (route.method !== method || route.parts.length !== parts.length) continue;
    const params = {};
    const matches = route.parts.every((part, index) => {
      if (!part.startsWith(":")) return part === parts[index];
      params[part.slice(1)] = parts[index];
      return true;
    });
    if (matches) return { handler: route.handler, params };
  }
  return undefined;
}
