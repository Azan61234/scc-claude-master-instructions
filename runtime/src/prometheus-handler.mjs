import {
  PROMETHEUS_CONTENT_TYPE,
  renderPrometheusMetrics
} from "./prometheus-metrics.mjs";

/**
 * Framework-neutral Node HTTP handler for GET /metrics.
 * The host must inject an authentication/authorization check backed by its
 * trusted monitoring identity. No unauthenticated scrape is permitted.
 */
export function createPrometheusMetricsHandler({ getSnapshot, authorizeScrape } = {}) {
  if (typeof getSnapshot !== "function") throw new TypeError("getSnapshot is required");
  if (typeof authorizeScrape !== "function") throw new TypeError("authorizeScrape is required");

  return async function prometheusMetricsHandler(request, response) {
    const path = typeof request?.url === "string" ? request.url.split("?", 1)[0] : "";
    if (path !== "/metrics") {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found\n");
      return;
    }
    if (request.method !== "GET") {
      response.writeHead(405, { allow: "GET", "content-type": "text/plain; charset=utf-8" });
      response.end("Method not allowed\n");
      return;
    }

    let authorized = false;
    try { authorized = await authorizeScrape(request) === true; } catch { /* fail closed */ }
    if (!authorized) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end("Forbidden\n");
      return;
    }

    try {
      const body = renderPrometheusMetrics(await getSnapshot());
      response.writeHead(200, {
        "content-type": PROMETHEUS_CONTENT_TYPE,
        "cache-control": "no-store"
      });
      response.end(body);
    } catch {
      response.writeHead(503, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store"
      });
      response.end("Metrics unavailable\n");
    }
  };
}
