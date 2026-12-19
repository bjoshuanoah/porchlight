// tool-contracts.js — the generic tool-family interface contracts of record
// (PORCH-189, PORCH-I-013 pair 1: the code-home split).
//
// The runtime package DEFINES every generic tool family's interface: the
// tool names, the real parameter schemas, and the family's gate key. The
// hub module IMPLEMENTS them behind the contracts (storage, the browser
// engine, the inference machinery, the scheduler) — the implementations,
// the concrete providers, and the social connectors never enter this
// package. Porchlight's own connectors (the social drafting family) are
// hub-side only by this same law and carry NO runtime contract.
//
// A hub implements a contract by registering tools that satisfy
// `assertTollContractTool` (name + gateKey from the contract, a real
// parameter schema, and run). The registry's allowed()/run() composition
// composes the owner gate underneath (the hub's gate service), so a
// disabled family never declares and never executes.

/** The owner-gated tool families of record (one ToolGate document each). */
export const TOOL_GATE_FAMILIES = Object.freeze([
	"workspace",
	"search",
	"fetch",
	"reader",
	"pdf",
	"image",
	"social",
	"jobs",
	"code",
]);

const SCHEMA_ADDITIONAL = false;

/** The workspace family: the member's agent-managed, sandboxed file store. */
export const WORKSPACE_TOOL_CONTRACT = Object.freeze({
	family: "workspace",
	gateKey: "workspace",
	methods: Object.freeze(["list", "read", "create", "update", "delete", "parse", "deliver", "move"]),
	tools: Object.freeze({
		workspace_list: Object.freeze({
			phrase: "Listed the files in your workspace", name: "workspace_list",
			description: "List the member's workspace files (names and sizes), under an optional subpath of their workspace.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					path: { type: "string", description: "An optional subpath of the workspace to list beneath." },
				},
				required: [],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		workspace_read: Object.freeze({
			phrase: "Opened one of your files", name: "workspace_read",
			description: "Read one member workspace file's content into the turn.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					path: { type: "string", description: "The workspace file's path of record." },
				},
				required: ["path"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		workspace_write: Object.freeze({
			phrase: "Wrote one of your files", name: "workspace_write",
			description: "Create or update one file in the member's workspace (create and update are the writing half). The optional project names one of the member's projects — material filed there renders under that project.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					path: { type: "string", description: "The workspace file's path of record." },
					content: { type: "string", description: "The file content to write." },
					project: { type: "string", description: "The member project's name of record to file this material under, when one applies." },
				},
				required: ["path", "content"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		workspace_delete: Object.freeze({
			phrase: "Removed one of your files or an empty folder", name: "workspace_delete",
			description: "Delete one file, or one EMPTY directory, from the member's workspace (audited; in V1 a delete is irreversible). A populated directory refuses — remove its files first, then delete the empty directory itself.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					path: { type: "string", description: "The workspace file's path of record." },
				},
				required: ["path"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		workspace_move: Object.freeze({
			phrase: "Moved one of your files", name: "workspace_move",
			description: "Move one workspace file or folder to a destination path in the workspace (rename is a move within the same directory). Binary-safe and atomic: bytes never leave the store, an existing destination refuses, timestamps carry through, and a folder move takes its whole subtree.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					path: { type: "string", description: "The workspace source path of record." },
					destination: { type: "string", description: "The destination workspace path of record (something already there refuses the move)." },
				},
				required: ["path", "destination"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		workspace_parse: Object.freeze({
			phrase: "Read inside one of your files", name: "workspace_parse",
			description: "Parse one member workspace file (text, CSV, spreadsheet, PDF) into structured content the turn reasons over. Produces content only — never code execution.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					path: { type: "string", description: "The workspace file's path of record." },
				},
				required: ["path"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		workspace_deliver: Object.freeze({
			phrase: "Brought a file to the conversation", name: "workspace_deliver",
			description: "Deliver one workspace file to the member in conversation: it renders as a file row with view and download. Files always live in the workspace — delivery never copies. The optional project files the delivery under one of the member's projects of record.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					path: { type: "string", description: "The workspace file's path of record." },
					note: { type: "string", description: "An optional note rendered beside the file row." },
					project: { type: "string", description: "The member project's name of record to file this delivery under, when one applies." },
				},
				required: ["path"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
	}),
});

/** The web-access family: search, full HTTP fetch, and page reading. */
export const WEB_TOOL_CONTRACT = Object.freeze({
	family: "web",
	methods: Object.freeze(["search", "fetch", "read"]),
	tools: Object.freeze({
		web_search: Object.freeze({
			gateKey: "search",
			phrase: "Searched the web", name: "web_search",
			description: "Search the web for <query>. Returns bounded results: titles, links, and snippets.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					query: { type: "string", description: "The search text." },
					limit: { type: "number", description: "Maximum results (bounded by the hub)." },
				},
				required: ["query"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		web_fetch: Object.freeze({
			gateKey: "fetch",
			phrase: "Fetched a page from the web", name: "web_fetch",
			description: "Fetch one URL with a full HTTP request (method, headers, body) and return the bounded response.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					url: { type: "string", description: "The absolute http(s) URL to request." },
					method: { type: "string", description: "HTTP method (default GET)." },
					headers: { type: "object", description: "Request headers." },
					body: { type: "string", description: "The request body, when the method carries one." },
				},
				required: ["url"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		web_read: Object.freeze({
			gateKey: "reader",
			phrase: "Read a page from the web", name: "web_read",
			description: "Load one page (including JavaScript-heavy pages), wait for render, and return its readable content.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					url: { type: "string", description: "The absolute http(s) URL to read." },
				},
				required: ["url"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
	}),
});

/** The composed-artifacts family: PDF rendering and V1 image shapes. */
export const ARTIFACTS_TOOL_CONTRACT = Object.freeze({
	family: "artifacts",
	methods: Object.freeze(["renderPdf", "generateImage"]),
	tools: Object.freeze({
		pdf_render: Object.freeze({
			gateKey: "pdf",
			phrase: "Created a PDF for you", name: "pdf_render",
			description: "Compose a PDF document for the member from text or markdown (native) or a rich layout document, landing it in their workspace.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					content: { type: "string", description: 'The document content: text, markdown, or a rich-layout document. Markdown composes natively: headings, lists, paragraphs, and ```code fences render in a fit-the-page monospace face (leading spaces preserved, never wrapped mid-line; overlong monospace rows refuse rather than degrade). A ```shape fence draws real vector graphics on any hub: a `canvas <width> <height>` row, then `circle cx cy r`, `cross cx cy r`, `line x1 y1 x2 y2`, `rect x y w h` rows inside it — use it for shape-class asks (simple graphics); engine-class content stays honest: rich layouts ride format "layout" and need the provisioned engine.' },
					format: { type: "string", enum: ["text", "markdown", "layout"], description: "How the content renders (default markdown)." },
					filename: { type: "string", description: "The workspace file name for the rendered PDF." },
				},
				required: ["content"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		image_generate: Object.freeze({
			gateKey: "image",
			phrase: "Created an image for you", name: "image_generate",
			description: "Compose an image from a prompt and land it in the member's workspace. When the hub has no image-capable model, the answer says so honestly.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					prompt: { type: "string", description: "What the image shows." },
					filename: { type: "string", description: "The workspace file name for the image." },
				},
				required: ["prompt"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
	}),
});

/** The scheduled-jobs family: reminders and recurring agent-initiated turns.
 * The schedule of record is the STRUCTURED recurrence spec (the
 * structured-schedule ruling, Brian, Dec 2026): this schema enumerates the
 * grammar's fields — the class plus that class's fields — and the member's
 * plain language resolves through it at the seam. An unresolvable input
 * (a missing time, a phrase outside the grammar) refuses the write with
 * the missing field named; never a free-text schedule, never an invented
 * time. */
export const JOBS_TOOL_CONTRACT = Object.freeze({
	family: "jobs",
	gateKey: "jobs",
	methods: Object.freeze(["schedule", "complete", "read"]),
	tools: Object.freeze({
		job_schedule: Object.freeze({
			phrase: "Scheduled a job", name: "job_schedule",
			description: "Create a scheduled job for the member: a reminder (fires once at a time) or a recurring job (fires on a recurring schedule). Resolve the member's plain-language request into the structured schedule fields below — if a field the member's words do not name is required (a time, a day of the week, an ordinal), ask the member for it and schedule nothing. The member manages their jobs in the jobs panel.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					prompt: { type: "string", description: "What the agent runs when the job fires (a reminder's delivered message, or the recurring work's instruction)." },
					title: { type: "string", description: "A short, friendly, member-editable display title (\"Drink water\") — separate from the work; omit and the tool derives one from the prompt." },
					kind: { type: "string", enum: ["reminder", "recurring"], description: "A one-shot reminder (fires once, class \"once\") or a recurring job (class interval, daily, weekly, or monthly-ordinal)." },
					schedule: {
						type: "object",
						description: "The structured recurrence spec of record — the class plus that class's fields. Never free text; never a cron string.",
						properties: {
							class: { type: "string", enum: ["once", "interval", "daily", "weekly", "monthly-ordinal"], description: "The recurrence class." },
							at: { type: "string", description: "once only — the one-time moment, YYYY-MM-DDTHH:mm, in the member's timezone. Exactly one of at / delayMs." },
							delayMs: { type: "integer", description: "once only (exactly one of at / delayMs) — the relative timer: \"set a timer for 2 minutes\" resolves to 120000, and it fires that long after the scheduling write (never a clock time, never a timezone question). A timer request without a duration refuses — ask the member for it (\"Give a duration for the timer\"). Positive whole milliseconds, at most 30 days." },
							hours: { type: "number", description: "interval only — every N hours (a positive number)." },
							time: { type: "string", description: "daily, weekly, and monthly-ordinal only — the time of day, HH:mm." },
							weekday: { type: "integer", description: "weekly and monthly-ordinal only — the day of the week: 0 Sunday, 1 Monday, … 6 Saturday." },
							ordinal: { type: "string", enum: ["first", "second", "third", "fourth", "fifth", "last"], description: "monthly-ordinal only — which weekday of the month (\"the fourth Sunday\", \"the last Friday\")." },
						},
						required: ["class"],
						additionalProperties: SCHEMA_ADDITIONAL,
					},
					timezone: { type: "string", description: "The member's own timezone (the browser zone rides the turn's context note) — every field resolves in it." },
				},
				required: ["prompt", "kind", "schedule"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		job_complete: Object.freeze({
			phrase: "Marked the job done", name: "job_complete",
			description: "Mark the scheduled job's run complete through the dedicated completion surface: record its outcome (success or failure) with a short log. Only a scheduled fire that you are running carries an open run.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					outcome: { type: "string", enum: ["success", "failure"], description: "How the scheduled work landed: success or failure." },
					log: { type: "string", description: "A short log of what happened on the run." },
				},
				required: ["outcome"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		job_read: Object.freeze({
			phrase: "Reviewed your jobs list", name: "job_read",
			description: "Read your assigned scheduled jobs live from the engine, never memory: with no arguments, list every job assigned to you (title, plain-language schedule, status, next run); with a jobId, read that job's full contract (title, instructions, schedule spec, action, delivery, status, provenance) and its run history. Use it to answer what is on the list, what a job's contract is after an edit, and what a job last did — the same reads the jobs panel serves.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					jobId: { type: "string", description: "A specific job to read (its full contract and run history). Omit to list the jobs assigned to you." },
				},
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
	}),
});

/**
 * The code family (PORCH-I-013 pair 8, PORCH-229, Brian's Dec 16, 2026
 * ruling): the agent's own Python venv beside the member's workspace,
 * executing only agent-written scripts that live in the member's
 * workspace — "I think it would be beneficial for the agent to have its
 * own python venv that it can run from the workspace. That way it can run
 * tools that it creates as it needs." The hub implements the family
 * behind these interfaces: the jail (the pair-2 workspace seam), the
 * resource ceilings, the environment sweep, and the managed egress path
 * for pip all live there; the interface of record lives here.
 *
 * Autonomy of record (Brian, Dec 16, 2026): "User uploads csv or excel
 * doc, agent can create a script to parse it with pandas or whatever" —
 * the canonical create-and-run flow; intake stays execution-free, deeper
 * analysis is the composed script running jailed.
 */
export const CODE_TOOL_CONTRACT = Object.freeze({
	family: "code",
	gateKey: "code",
	methods: Object.freeze(["run", "installLibraries"]),
	tools: Object.freeze({
		run_code: Object.freeze({
			phrase: "Ran a script in your workspace", name: "run_code",
			description: "Run one script the agent wrote in the member's workspace through the agent's own Python venv. The script path resolves inside the member's workspace and nowhere else — anything outside it refuses. Returns the script's captured output.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					script: { type: "string", description: "The script's workspace path (the file the agent wrote there)." },
					args: { type: "array", items: { type: "string" }, description: "The script's argv tokens. Use FULL WORKSPACE PATHS for the input/output files the script should touch — the run can read and write only inside the member's workspace." },
					project: { type: "string", description: "The member project's name of record the run's outputs file under, when one applies." },
				},
				required: ["script"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
		install_libraries: Object.freeze({
			phrase: "Installed Python libraries", name: "install_libraries",
			description: "Install Python libraries into the agent's own venv with pip, so a workspace script can import them. The install rides the hub's managed egress path.",
			parameters: Object.freeze({
				type: "object",
				properties: {
					packages: { type: "array", items: { type: "string" }, description: "The package specifiers to install (e.g. \"pandas\" or \"pandas==2.2.1\"). At least one." },
				},
				required: ["packages"],
				additionalProperties: SCHEMA_ADDITIONAL,
			}),
		}),
	}),
});

/**
 * The runtime-package contracts of record. The social family is
 * deliberately ABSENT: Porchlight's connectors are hub-side only (the agent
 * module rides the social module's service verticals) — they never enter
 * this package.
 */
export const TOOL_CONTRACTS = Object.freeze({
	workspace: WORKSPACE_TOOL_CONTRACT,
	web: WEB_TOOL_CONTRACT,
	artifacts: ARTIFACTS_TOOL_CONTRACT,
	jobs: JOBS_TOOL_CONTRACT,
	code: CODE_TOOL_CONTRACT,
});

/** The contract tools' descriptor bank: name → { gateKey, description, parameters, phrase }.
 * PORCH-220 (pair 14): the presentation phrase field of record rides each
 * descriptor beside its parameter schema — the tool activity rows' one
 * family-language source (the jobs-read exemplar: "Reviewed your jobs
 * list"). Presentation copy only: it never rides the inference seam's
 * descriptor projection (the model reads name/description/parameters). */
export const TOOL_CONTRACT_TOOLS = Object.freeze(
	Object.fromEntries(
		Object.values(TOOL_CONTRACTS).flatMap((contract) =>
			Object.values(contract.tools).map((tool) => [
				tool.name,
				{ family: contract.family, gateKey: tool.gateKey ?? contract.gateKey ?? null, description: tool.description, parameters: tool.parameters, phrase: tool.phrase },
			]),
		),
	),
);

/**
 * Validate + project one hub-side implementation of a contract tool for
 * registry registration (the code-home split's seam): the name must be a
 * contract tool of record, the implementation must carry `run`, and the
 * descriptor's schema/description ride the contract of record (the
 * implementation never re-declares a schema — one schema of record per
 * tool). Returns the registry-ready descriptor carrying the contract's
 * `gateKey` so the hub composes the owner gate underneath.
 *
 * @param {{ name: string, run: (args: object, authority: object) => Promise<unknown>, gateKey?: string }} impl
 * @returns {{ name: string, description: string, parameters: object, gateKey: string | null, run: (args: object, authority: object) => Promise<unknown> }}
 */
export function toolContractImplementation(impl) {
	if (!impl || typeof impl !== "object") {
		throw new TypeError("toolContractImplementation: an implementation object is required");
	}
	const contract = TOOL_CONTRACT_TOOLS[impl.name];
	if (!contract) {
		throw new TypeError(
			`toolContractImplementation: ${String(impl?.name)} is not a contract tool of record — generic tool families declare through the runtime package's contracts (workspace, web, artifacts, jobs, code); the social connectors are hub-side and never ride these contracts`,
		);
	}
	if (typeof impl.run !== "function") {
		throw new TypeError(`toolContractImplementation: ${impl.name} must carry a run(args, authority) — the hub implements behind the contract`);
	}
	if (impl.gateKey != null && impl.gateKey !== contract.gateKey) {
		throw new TypeError(`toolContractImplementation: ${impl.name} carries gateKey ${String(impl.gateKey)} — its family gate of record is ${String(contract.gateKey)}`);
	}
	return {
		name: impl.name,
		description: contract.description,
		parameters: contract.parameters,
		gateKey: contract.gateKey,
		// PORCH-220 (pair 14): the presentation phrase rides beside the
		// schema everywhere the descriptor is projected — the rows' one
		// family-language source.
		phrase: contract.phrase,
		run: impl.run,
	};
}
