import { isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HOP_BY_HOP_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "proxy-connection", "host"
]);

function validPublicOrigin(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new TypeError("publicOrigin must be an absolute origin"); }
  if (parsed.origin !== value ||
      (parsed.protocol !== "https:" &&
       !(parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)))) {
    throw new TypeError("publicOrigin must be an exact HTTPS origin (loopback HTTP is development-only)");
  }
  return parsed;
}

/** Read only the IP injected by createSccNodeHttpAdapter after proxy validation. */
export function getSccTrustedClientIp(request) {
  const value = request?.headers?.get?.("x-scc-trusted-client-ip");
  return typeof value === "string" && isIP(value) !== 0 ? value : null;
}

/**
 * Bridge Node's http.Server request/response objects to the Fetch-compatible
 * SCC auth handler. The injected getClientIp callback must trust only the
 * direct peer or explicitly configured reverse-proxy CIDRs.
 */
export function createSccNodeHttpAdapter({
  fetchHandler,
  publicOrigin,
  getClientIp,
  onError
} = {}) {
  if (typeof fetchHandler !== "function") throw new TypeError("fetchHandler is required");
  const origin = validPublicOrigin(publicOrigin);
  if (typeof getClientIp !== "function") throw new TypeError("trusted getClientIp callback is required");
  if (onError !== undefined && typeof onError !== "function") throw new TypeError("onError must be a function");

  return async function handleNodeHttpRequest(incoming, outgoing) {
    try {
      if (!incoming || !outgoing || typeof incoming.method !== "string" ||
          typeof incoming.url !== "string") {
        throw new TypeError("invalid Node HTTP request");
      }
      const url = new URL(incoming.url, origin);
      if (url.origin !== origin.origin) {
        outgoing.statusCode = 400;
        outgoing.setHeader("content-type", "application/json; charset=utf-8");
        outgoing.setHeader("cache-control", "no-store");
        outgoing.end(JSON.stringify({ error: "invalid_request" }));
        return;
      }

      const headers = new Headers();
      for (const [name, raw] of Object.entries(incoming.headers ?? {})) {
        const normalizedName = name.toLowerCase();
        if (normalizedName === "x-scc-trusted-client-ip" ||
            HOP_BY_HOP_HEADERS.has(normalizedName) || raw === undefined) continue;
        if (Array.isArray(raw)) {
          for (const value of raw) headers.append(name, value);
        } else {
          headers.append(name, String(raw));
        }
      }
      const ip = await getClientIp(incoming);
      if (typeof ip === "string" && isIP(ip) !== 0) {
        headers.set("x-scc-trusted-client-ip", ip);
      }

      const method = incoming.method.toUpperCase();
      const hasBody = !["GET", "HEAD"].includes(method);
      const init = { method, headers };
      if (hasBody) {
        init.body = Readable.toWeb(incoming);
        init.duplex = "half";
      }
      const request = new Request(url, init);
      const response = await fetchHandler(request);
      if (!(response instanceof Response)) throw new TypeError("Fetch handler must return a Response");

      outgoing.statusCode = response.status;
      response.headers.forEach((value, name) => outgoing.setHeader(name, value));
      if (!response.body) {
        outgoing.end();
        return;
      }
      await pipeline(Readable.fromWeb(response.body), outgoing);
    } catch (error) {
      try { onError?.(Object.freeze({ name: error?.name ?? "Error" })); } catch {}
      if (outgoing.headersSent || outgoing.destroyed) {
        outgoing.destroy();
        return;
      }
      outgoing.statusCode = 500;
      outgoing.setHeader("content-type", "application/json; charset=utf-8");
      outgoing.setHeader("cache-control", "no-store");
      outgoing.setHeader("referrer-policy", "no-referrer");
      outgoing.end(JSON.stringify({ error: "internal_error" }));
    }
  };
}
