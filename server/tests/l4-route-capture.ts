// Test-only preload. Retain the root Hono router; its route array is shared with mounted clones.
import { Hono } from "hono";
import { writeFileSync } from "node:fs";
const route = Hono.prototype.route;
let largest: Hono | undefined;
Hono.prototype.route = function (...args: Parameters<typeof route>) {
  const result = route.apply(this, args);
  if (!largest || this.routes.length > largest.routes.length) largest = this;
  return result;
};
const output = process.env.E2E_ROUTE_FILE;
if (output)
  setInterval(() => {
    if (largest)
      writeFileSync(
        output,
        JSON.stringify(
          largest.routes.map((r) => ({ method: r.method, path: r.path })),
        ),
      );
  }, 500).unref();
