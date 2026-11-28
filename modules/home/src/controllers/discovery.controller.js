import { delegate } from "./transport.js";

/**
 * Discovery controller (PORCH-161). Transport-specific translation between
 * HTTP and DiscoveryService — the scan and confirm-gated onboarding
 * endpoints the add-device flow rides (discovery first, manual entry only
 * as the explicit fallback).
 */
export class DiscoveryController {
  constructor(discovery) {
    this.discovery = discovery;
  }

  bearer = (req) => {
    const header = req.headers?.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
  };

  /** POST /homes/:homeId/devices/discovery — the owner's scan. */
  discover = async (req, res) => {
    return delegate(res, () => this.discovery.discover({
      accessToken: this.bearer(req),
      homeId: req.params?.homeId,
    }));
  };

  /** POST /homes/:homeId/devices/discovery/confirm — confirmation-gated onboarding. */
  confirm = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return delegate(res, () => this.discovery.confirm({
      accessToken: this.bearer(req),
      homeId: req.params?.homeId,
      payload,
      signature,
    }));
  };
}

export default DiscoveryController;
