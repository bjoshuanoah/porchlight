/**
 * MCP-for-the-home: the six tool implementations of the agent tool
 * registry (PORCH-149; PORCH-195 adds the homes read), riding the home
 * module's SERVICE verticals through the injected `surface` (the home
 * module's `toolSurface`) — the exact session-free service paths the home
 * module's UI routes resolve into. No hidden API: every tool carries the
 * REST route the family app UI can call for the same action (`uiRoute`),
 * and every call re-resolves the acting member's authorizeMember verdicts
 * live at the home services.
 *
 * The tools add NO authorization logic of their own — delegation stays
 * one-hub, one code path: identity + authority from the runtime's
 * composition seam 2, resource verdicts from the home module.
 */

/**
 * The six home tools' static descriptors of record. PORCH-181 (ac-6):
 * every descriptor carries a REAL parameter schema derived from its
 * service vertical — the exact argument shapes each tool's run validates
 * and the home service vertical accepts — and the empty-object wire
 * projection is retired (the wire refuses an inert declaration).
 */
export const HOME_TOOLS = Object.freeze({
	homesRead: {
		name: "home_list_homes",
		description:
			"List the homes this member can reach — every home with a live access record (memberships and grants). This is the addressing read: resolve a home here before listing its devices, reading its status, or acting inside it. Exactly as the member's Home surface lists them.",
		uiRoute: "GET /homes",
		// The vertical's selector of record is the acting member's scopes (the
		// delegation law), so the schema derived from the vertical carries no
		// model-bound argument and no required target parameter — the real
		// shape of the read, decided Dec 13, 2026. The registry project's
		// schema verbatim (never a bare empty object).
		parameters: {
			type: "object",
			properties: {},
			required: [],
		},
	},
	deviceList: {
		name: "home_list_devices",
		description: "List the devices of one home exactly as the member sees them on the home's dashboard.",
		uiRoute: "GET /homes/:homeId/devices",
		parameters: {
			type: "object",
			properties: {
				homeId: { type: "string", description: "The id of the home whose devices to list." },
			},
			required: ["homeId"],
		},
	},
	deviceCommand: {
		name: "home_device_command",
		description: "Send one command to one device, exactly as the member's dashboard control would.",
		uiRoute: "POST /devices/:deviceId/command",
		parameters: {
			type: "object",
			properties: {
				deviceId: { type: "string", description: "The id of the device to command." },
				command: { type: "string", description: "The command to send — the device's own command verb (for example \"off\")." },
				homeId: { type: "string", description: "The device's home, when known. The home resolves inside the service when omitted." },
			},
			required: ["deviceId", "command"],
		},
	},
	sceneRun: {
		name: "home_run_scene",
		description: "Run one saved scene of a home, exactly as the member's scene runner would.",
		uiRoute: "POST /scenes/:sceneId/run",
		parameters: {
			type: "object",
			properties: {
				sceneId: { type: "string", description: "The id of the scene to run." },
			},
			required: ["sceneId"],
		},
	},
	homeStatus: {
		name: "home_status",
		description: "Read one home's current surfaces — areas, devices, scenes, automations — exactly as the home's app screen serves them.",
		uiRoute: "GET /homes/:homeId",
		parameters: {
			type: "object",
			properties: {
				homeId: { type: "string", description: "The id of the home to describe." },
			},
			required: ["homeId"],
		},
	},
	eventReview: {
		name: "home_review_events",
		description: "Review a bounded page of a home's recent detection events, exactly as the home's alert surface serves them.",
		uiRoute: "GET /homes/:homeId/events",
		parameters: {
			type: "object",
			properties: {
				homeId: { type: "string", description: "The id of the home whose events to review." },
				limit: { type: "integer", description: "Optional page bound (a whole number)." },
				offset: { type: "integer", description: "Optional page offset (a whole number)." },
			},
			required: ["homeId"],
		},
	},
});

/**
 * @typedef {object} HomeToolSurface
 * The home module's session-free actor seams (every callable re-resolves
 * the member's permission verdicts live — the home module's one
 * authorization path). Injected at assembly; the agent module imports no
 * home source.
 * @property {({ did, detail? }) => Promise<Array<{ homeId: string, name?: string, accessClass: string, scopes?: object[] | null }>>} homes
 * @property {({ did, homeId }) => Promise<object>} status
 * @property {({ did, homeId, detail? }) => Promise<{ devices: object[] }>} listDevices
 * @property {({ did, deviceId, command, detail? }) => Promise<object>} sendCommand
 * @property {({ did, sceneId, detail? }) => Promise<object>} runScene
 * @property {({ did, homeId, limit?, offset? }) => Promise<{ events: object[], total?, hasMore? }>} reviewEvents
 */

/**
 * Build the SIX tool implementations over the injected surface. Each
 * `run(args, authority)` validates its arguments in plain language and
 * calls exactly one surface callable with the acting member and the agent
 * attribution detail (the home service stamps `source: "agent"` and the
 * audit row carries `agentTool`).
 *
 * @param {{ surface: HomeToolSurface }} param
 * @returns {Array<{ name: string, description: string, uiRoute: string, parameters?: object, homeScope?: boolean, run: (args: object, authority: { memberId: string, scopes: string[] }) => Promise<unknown> }>}
 */
export function createHomeTools({ surface }) {
	const attribution = (tool) => ({ agentTool: tool.name });
	return [
		{
			...HOME_TOOLS.homesRead,
			/**
			 * args: none — the acting member's scopes ARE the selector (the
			 * delegation law); the read lands one audit row per resolved home
			 * in the home module's audit family with the agent attribution.
			 */
			run: async (_args, authority) => surface.homes({ did: authority.memberId, detail: attribution(HOME_TOOLS.homesRead) }),
		},
		{
			...HOME_TOOLS.deviceList,
			/**
			 * args: { homeId } — the home's device listing, member-visible
			 * slice only (grant scopes filter server-side, the same verdicts
			 * the dashboard resolves).
			 */
			run: async ({ homeId }, authority) => {
				if (typeof homeId !== "string" || homeId.length === 0) {
					throw new Error("Porchlight needs to know which home's devices to list — name the home id.");
				}
				/**
				 * PORCH-198 chain-and-audit-truth: the listing read is an
				 * executed call — its row lands in the home audit family with
				 * member and agent attribution, matching the homes read above.
				 */
				return surface.listDevices({ did: authority.memberId, homeId, detail: attribution(HOME_TOOLS.deviceList) });
			},
		},
		{
			...HOME_TOOLS.deviceCommand,
			/**
			 * args: { deviceId, command, homeId? } — the home resolves inside
			 * the service when homeId is omitted (the same refusal shape the
			 * UI command path answers).
			 */
			run: async ({ deviceId, command, homeId = null }, authority) => {
				if (typeof deviceId !== "string" || deviceId.length === 0 || typeof command !== "string" || command.length === 0) {
					throw new Error("Porchlight needs both a device and the command to send — name them and the device will be reached.");
				}
				return surface.sendCommand({
					did: authority.memberId,
					homeId,
					deviceId,
					command,
					detail: attribution(HOME_TOOLS.deviceCommand),
				});
			},
		},
		{
			...HOME_TOOLS.sceneRun,
			homeScope: false, // the scene's home resolves inside the service
			run: async ({ sceneId }, authority) => {
				if (typeof sceneId !== "string" || sceneId.length === 0) {
					throw new Error("Porchlight needs to know which scene to run — name the scene id.");
				}
				return surface.runScene({
					did: authority.memberId,
					sceneId,
					detail: attribution(HOME_TOOLS.sceneRun),
				});
			},
		},
		{
			...HOME_TOOLS.homeStatus,
			run: async ({ homeId }, authority) => {
				if (typeof homeId !== "string" || homeId.length === 0) {
					throw new Error("Porchlight needs to know which home to describe — name the home id.");
				}
				return surface.status({ did: authority.memberId, homeId });
			},
		},
		{
			...HOME_TOOLS.eventReview,
			run: async ({ homeId, limit, offset }, authority) => {
				if (typeof homeId !== "string" || homeId.length === 0) {
					throw new Error("Porchlight needs to know which home's events to review — name the home id.");
				}
				const page = {};
				if (limit !== undefined) page.limit = limit;
				if (offset !== undefined) page.offset = offset;
				return surface.reviewEvents({ did: authority.memberId, homeId, ...page });
			},
		},
	];
}
