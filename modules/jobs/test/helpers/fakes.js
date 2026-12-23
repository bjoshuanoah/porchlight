/**
 * The jobs module's deterministic test fakes of record: a CollectionLike
 * fake with a UNIQUE-`_id` insert (the engine's idempotent fire claim
 * rides the unique-id race exactly as real Mongo resolves it), plus the
 * pinned-clock pattern the scheduler tests ride.
 */

export function fakeCollection() {
	const rows = [];
	return {
		rows,
		async insertOne(row) {
			if (rows.some((candidate) => candidate._id === row._id)) {
				const error = new Error("E11000 duplicate key error collection");
				error.code = 11000;
				throw error;
			}
			rows.push(structuredClone(row));
			return { acknowledged: true };
		},
		async find(filter = {}) {
			const entries = Object.entries(filter);
			return rows
				.filter((row) => entries.every(([key, value]) => row[key] === value))
				.map((row) => structuredClone(row));
		},
		async findOne(filter = {}) {
			const found = await this.find(filter);
			return found[0] ?? null;
		},
		async updateOne(filter, update = {}) {
			const entries = Object.entries(filter);
			const row = rows.find((candidate) => entries.every(([key, value]) => candidate[key] === value));
			if (!row) return { matchedCount: 0, modifiedCount: 0 };
			Object.assign(row, structuredClone(update.$set ?? {}));
			return { matchedCount: 1, modifiedCount: 1 };
		},
		async updateMany() {
			return { matchedCount: 0, modifiedCount: 0 };
		},
		async deleteOne(filter) {
			const entries = Object.entries(filter);
			const index = rows.findIndex((candidate) => entries.every(([key, value]) => candidate[key] === value));
			if (index === -1) return { deletedCount: 0 };
			rows.splice(index, 1);
			return { deletedCount: 1 };
		},
		async countDocuments(filter = {}) {
			const found = await this.find(filter);
			return found.length;
		},
	};
}

/** An engine wired to fresh fakes, the standard fixture of the suite. */
export function fakeEngine({ now = () => "2026-12-15T18:00:00.000Z", gates = null, fire = null, emit = null, networkId = null, delivery = null, availability = null } = {}) {
	return Promise.all([import("../../src/services/jobs-engine.service.js"), import("../../src/services/audit.service.js")]).then(([mod, auditMod]) => {
		const audit = new auditMod.JobsAuditService(fakeCollection(), now);
		const gatesOfRecord = gates ?? { enabled: async (key) => key === "jobs" };
		const engine = new mod.JobEngineService({
			jobs: fakeCollection(),
			runs: fakeCollection(),
			audit,
			gates: gatesOfRecord,
			fire,
			emit,
			delivery,
			networkId,
			availability,
			now,
		});
		return { mod, engine, audit, auditRows: audit.jobAudit.rows, jobs: engine.jobs, runs: engine.runs };
	});
}

/** A delivery layer wired to fresh fakes, the PORCH-204 fixture. */
export function fakeDelivery({ now = () => "2026-12-15T18:00:00.000Z", deliverTurn = null, notify = null, post = null, resolveNetworkId = null } = {}) {
	return Promise.all([
		import("../../src/services/delivery.service.js"),
		import("../../src/services/audit.service.js"),
	]).then(([mod, auditMod]) => {
		const audit = new auditMod.JobsAuditService(fakeCollection(), now);
		const delivery = new mod.JobDeliveryService({ deliverTurn, notify, post, resolveNetworkId, audit, now });
		return { mod, delivery, audit, auditRows: audit.jobAudit.rows };
	});
}

/** An engine + delivery layer wired together, the PORCH-204 integration fixture. */
export async function wiredEngine({ now, fire = null, emit = null, deliverTurn = null, notify = null, post = null, resolveNetworkId = null } = {}) {
	const { mod, delivery, auditRows } = await fakeDelivery({ now, deliverTurn, notify, post, resolveNetworkId });
	const { engine, runs, jobs } = await fakeEngine({ now, fire, emit, delivery });
	return { mod, delivery, engine, auditRows, runs, jobs };
}

/** Build a job of record straight through the engine (bypassing validation noise). */
export async function seedJob(engine, over = {}) {
	const created = await engine.createJob({
		ownerId: "did:porch:alice",
		title: "Drink water",
		instructions: "Remind Alice to drink water.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "Drink water" } },
		schedule: { spec: { class: "daily", time: "15:00" }, tz: null },
		...over,
	});
	return created.job;
}
