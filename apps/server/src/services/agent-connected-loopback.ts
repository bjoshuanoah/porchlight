/**
 * The Big-3 connected providers' loopback callback transport of record
 * (PORCH-305, the December 2026 rework of record, Brian): the hub's ONE
 * transport layer owns every socket path — the agent module's service takes
 * this listener through the injected `connectedProvidersSeam.listener`
 * option (boundary law PORCH-189: the agent module imports no node:http).
 *
 * Binds 127.0.0.1 and falls back along the provider's preferred ports
 * (Codex's registered localhost:1455 first, per its login flow), then to an
 * ephemeral port — a busy port degrades honestly, never silently. The
 * listener names its OWN bound origin so the connect flow mints the
 * loopback redirect from the transport's actual bind address, never a
 * hardcoded literal in the flow (PORCH-311: the loopback transport IS the
 * local fallback; the minted decision resolves, never a constant).
 *
 * The callback lands the exchange through the service's onCallback verdict
 * (the awaited handshake returns the outcome of record, PORCH-325) and the
 * response page is the ONE branded callback terminal
 * (connectedProviderCallbackPage, consumed through @porchlight/agent's
 * published entry — the same page the hosted-origin route renders, both
 * origins brand the same). A transport-side failure renders the branded
 * refusal — the terminal never declares a success the exchange refused.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import { connectedProviderCallbackPage } from "@porchlight/agent";

export type ConnectedLoopbackCallbackVerdict = {
  connected: boolean;
  label?: string | null;
  detail?: string | null;
};

export type ConnectedLoopbackOnCallback = (query: Record<string, string>) => Promise<ConnectedLoopbackCallbackVerdict | void> | ConnectedLoopbackCallbackVerdict | void;

export type ConnectedLoopbackListener = (opts: {
  ports: number[];
  path: string;
  onCallback: ConnectedLoopbackOnCallback;
}) => Promise<{ port: number; origin: string; close: () => void }>;

function listenOn(
  port: number,
  path: string,
  onCallback: ConnectedLoopbackOnCallback,
): Promise<{ port: number; server: http.Server }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ port: number; server: http.Server }>();
  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname === path) {
      const record = async () => {
        let verdict: ConnectedLoopbackCallbackVerdict | void;
        try {
          verdict = await onCallback(Object.fromEntries(url.searchParams));
        } catch {
          verdict = { connected: false }; // the transport-side failure renders the branded refusal, never a success
        }
        const page = connectedProviderCallbackPage({
          connected: Boolean(verdict && verdict.connected),
          label: verdict && typeof verdict.label === "string" ? verdict.label : null,
          detail: verdict && typeof verdict.detail === "string" ? verdict.detail : null,
        });
        // The terminal is one-shot: the response closes its own connection
        // (the flow's listener is already closed by the exchange's
        // completion — no keep-alive socket may hold the bound port open
        // after the page lands, and the browser keeps no reuse on a
        // terminal page).
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" });
        res.addListener("finish", () => server.closeIdleConnections());
        res.end(page);
      };
      void record();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  server.once("error", reject);
  server.listen(port, "127.0.0.1", () => {
    resolve({ port: (server.address() as { port: number }).port, server });
  });
  return promise;
}

export const connectedProviderLoopbackListener: ConnectedLoopbackListener = async ({ ports, path, onCallback }) => {
  for (const port of ports) {
    try {
      const bound = await listenOn(port, path, onCallback);
      return { port: bound.port, origin: `http://127.0.0.1:${bound.port}`, close: () => bound.server.close() };
    } catch {
      continue; // busy port — the fallback chain rides on, never silent-stalls
    }
  }
  const bound = await listenOn(0, path, onCallback);
  return { port: bound.port, origin: `http://127.0.0.1:${bound.port}`, close: () => bound.server.close() };
};
