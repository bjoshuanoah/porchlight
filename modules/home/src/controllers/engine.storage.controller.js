import { delegate } from "./transport.js";

/**
 * Engine storage controller (PORCH-171). Transport-specific translation
 * between HTTP and EngineStorageService — the owner-gated storage answer
 * status read, the write-test passthrough, and the device-signed configure
 * under /api/home. The service relays to the engine console's storage
 * plane of record (PORCH-136); this controller carries no domain logic.
 */
export class EngineStorageController {
	constructor(engineStorage) {
		this.engineStorage = engineStorage;
	}

	bearer = (req) => {
		const header = req.headers?.authorization ?? "";
		return header.startsWith("Bearer ") ? header.slice(7) : null;
	};

	/** GET /homes/:homeId/engine/storage — the live storage answer. */
	status = async (req, res) => {
		return delegate(res, () => this.engineStorage.status({
			accessToken: this.bearer(req),
			homeId: req.params?.homeId,
		}));
	};

	/** POST /homes/:homeId/engine/storage/test — one location's write-test. */
	test = async (req, res) => {
		return delegate(res, () => this.engineStorage.testLocation({
			accessToken: this.bearer(req),
			homeId: req.params?.homeId,
			location: req.body?.location,
		}));
	};

	/** PUT /homes/:homeId/engine/storage — the signed storage answer of record. */
	configure = async (req, res) => {
		const { payload, signature } = req.body ?? {};
		return delegate(res, () => this.engineStorage.configure({
			accessToken: this.bearer(req),
			homeId: req.params?.homeId,
			payload,
			signature,
		}));
	};
}

export default EngineStorageController;
