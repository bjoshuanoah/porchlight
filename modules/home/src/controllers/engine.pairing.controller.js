import { delegate } from "./transport.js";

/**
 * Engine pairing controller (PORCH-170). Transport-specific translation
 * between HTTP and EnginePairingService — the owner-gated scan, the
 * device-signed confirm-once pair + unpair, and the family-facing
 * connection status under /api/home.
 */
export class EnginePairingController {
	constructor(enginePairing) {
		this.enginePairing = enginePairing;
	}

	bearer = (req) => {
		const header = req.headers?.authorization ?? "";
		return header.startsWith("Bearer ") ? header.slice(7) : null;
	};

	/** POST /homes/:homeId/engine/scan — the owner's listing of announced engines. */
	scan = async (req, res) => {
		return delegate(res, () => this.enginePairing.scan({
			accessToken: this.bearer(req),
			homeId: req.params?.homeId,
		}));
	};

	/** POST /homes/:homeId/engine/pair — the signed confirm-once. */
	pair = async (req, res) => {
		const { payload, signature } = req.body ?? {};
		return delegate(res, () => this.enginePairing.pair({
			accessToken: this.bearer(req),
			homeId: req.params?.homeId,
			payload,
			signature,
		}));
	};

	/** POST /homes/:homeId/engine/unpair — the signed owner teardown. */
	unpair = async (req, res) => {
		const { payload, signature } = req.body ?? {};
		return delegate(res, () => this.enginePairing.unpair({
			accessToken: this.bearer(req),
			homeId: req.params?.homeId,
			payload,
			signature,
		}));
	};

	/** GET /homes/:homeId/engine/status — the family connection state. */
	status = async (req, res) => {
		return delegate(res, () => this.enginePairing.status({
			accessToken: this.bearer(req),
			homeId: req.params?.homeId,
		}));
	};
}

export default EnginePairingController;
