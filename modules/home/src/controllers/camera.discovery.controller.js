import { delegate } from "./transport.js";

/**
 * Camera discovery controller (PORCH-160). Transport-specific translation
 * between HTTP and CameraDiscoveryService — the scan and confirm routes the
 * discovery-first add-camera flow rides (manual stream-URL entry stays the
 * explicit fallback on the existing camera register route).
 */
export class CameraDiscoveryController {
  constructor(cameraDiscovery) {
    this.cameraDiscovery = cameraDiscovery;
  }

  bearer = (req) => {
    const header = req.headers?.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
  };

  /** POST /homes/:homeId/cameras/discovery — the owner's camera scan. */
  discover = async (req, res) => {
    return delegate(res, () => this.cameraDiscovery.discover({
      accessToken: this.bearer(req),
      homeId: req.params?.homeId,
    }));
  };

  /** POST /homes/:homeId/cameras/discovery/confirm — the signed confirm. */
  confirm = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return delegate(res, () => this.cameraDiscovery.confirm({
      accessToken: this.bearer(req),
      homeId: req.params?.homeId,
      payload,
      signature,
    }));
  };
}

export default CameraDiscoveryController;
