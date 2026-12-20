<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->

---

# Porchlight Repository Contract

<!-- This section is PORCH-001's structural contract. It defines the monorepo ownership and layering rules that every contributor follows. It is the authoritative word on repo structure; the Turborepo guidance block above is a tooling note, not a repo contract. -->

## Monorepo map

```
porchlight/
├── apps/
│   ├── server/     # Hub runtime: Express API transport + thin system vertical (health, bootstrap) — @porchlight/server (never published to the registry: the single-package fold (PORCH-255) carries it inside the porchlight payload via bundleDependencies)
│   └── web/        # Static SPA shell placeholder — @porchlight/web (private)
├── modules/
│   ├── identity/   # Identity domain: routes → controllers → services → models — @porchlight/identity (public)
│   ├── social/     # Social domain: routes → controllers → services → models — @porchlight/social (public)
│   ├── agent/      # Agent domain: model profiles (InferenceProfile/ProfileAssignment), the three-part
│   │               #   resolution chain (admin availability gate → parental narrowing → type/member), the
│   │               #   profile-routed inference seam into @porchlight/agent-runtime, provenance,
│   │               #   never-silent degradation, and the per-member nanobot-class migration surface
│   │               #   (one-time export-artifact import with read-back, admin-gated) — @porchlight/agent (public) (PORCH-148/151)
│   └── home/       # Home domain: homes, rooms/outdoor areas, device command lifecycle, scenes, automations, home audit — @porchlight/home (public) (PORCH-137)
├── packages/
│   ├── shared/     # Domain-agnostic helpers/types shared across the module boundary — @porchlight/shared (public)
│   ├── hal/        # Platform HAL: the thin native integration layer (VideoToolbox/CoreML/Vision on macOS, Linux first cut) — @porchlight/hal (private); the only package allowed to touch OS frameworks (PORCH-132)
│   ├── config/     # Engine config plane: zone/mask definitions (percent frame coords), composition resolver, speed calibration, configuration profiles + the admin console REST surface — @porchlight/config (private) (PORCH-135)
│   ├── stream/     # Engine stream manager: one upstream connection per camera, every consumer fed (recorder mpegts relay, rgb/mjpeg/pcm lanes, /live serving, bus health events) — @porchlight/stream (private) (PORCH-154)
│   ├── console/    # Admin console SPA: zone/mask editor, composition inspector, speed calibration, profile editor + layer inspector (MUI, React, Vite) — @porchlight/console (private) (PORCH-135)
│   ├── cli/        # porchlight CLI — global bin, the npm install surface (`npm install -g porchlight`) (public)
│   └── agent-runtime/  # Agent runtime library: the driftless agent runtime ported as the MIT open-source unit — loop, per-member memory/topic/keyset stores, SOUL injection, MCP client, and the inference/tool seams (nothing hub-specific imports in) — @porchlight/agent-runtime (public) (PORCH-147)
├── docs/           # Release verification instructions (signed supply-chain anchor)
├── .github/workflows/  # CI (lint/typecheck/build/test on Node 24) and npm-publish (npm publish with provenance via OIDC trusted publishing + signed GitHub Releases)
└── scripts/        # Build/lint/boundary-check/release tooling (not a published package)
```

## Module ownership map

Every domain module owns its complete route → controller → service → model path. Endpoints are traceable to exactly one owning module:

- `apps/server` routes/controllers call into `@porchlight/identity`, `@porchlight/social`, and `@porchlight/home`; it performs no domain logic. It is never published to the registry: the single-package fold (PORCH-255, Brian's ruling of record) packs `@porchlight/server` — with its whole first-party closure and the tool-dependency substrate — inside the one published `porchlight` payload via the root manifest's `bundleDependencies`, and NO @porchlight/* registry entry is ever created; the CLI spawns it as the hub child process and imports no domain code (PORCH-003: `npm install -g porchlight` must be dependency-complete).
- `@porchlight/identity` owns all identity models and identity-only service logic.
- `@porchlight/social` owns all social models and social-only service logic.
- `@porchlight/home` owns all home models and home-only service logic (homes, areas, devices/scenes/automations, the home audit trail, and the device adapter seam); identity is referenced only through injected callbacks, and the engine (PORCH-I-009) stays a separate service boundary.
- `@porchlight/agent` owns all agent models and agent-only service logic (model profiles, the resolution chain, the parental narrowing's enforcement, provenance, and the profile-routed inference into `@porchlight/agent-runtime`); identity and home are referenced only through injected callbacks, and the runtime library lives as its own package the module consumes (PORCH-147/148).
- `@porchlight/shared` owns no domain models — only cross-domain-agnostic helpers.
- `packages/cli` (`porchlight`) is the global install surface and entrypoint — the one-command bring-up owner (`setup`/`start`/`stop`/`status`/`bootstrap`/`service`): it manages daemon processes (installer-managed Mongo + Redis binaries), the tunnel, launchd/systemd supervision, and drives bootstrap over HTTP. It performs no domain logic and imports no domain models (domain behavior lives in the hub server's module services).
- `apps/web` is a static shell; no server-side imports.

Cross-module rule: a module's implementation source tree is never imported by another module. A module may only import another module's **published public entry** (`@porchlight/<module>`) — never its internals (`.../models`, `.../src/...`), and never its models. `identity` and `social` share zero models and never import each other's internals. `@porchlight/shared` is the sole permitted cross-module import; `@porchlight/server` and `@porchlight/web` are private and never imported by name.

## Layer convention

Business logic lives exclusively in the service layer. Routes carry the REST and MCP transport surfaces; controllers are transport-specific factories that translate between HTTP and the domain; controllers call services; services own the models. Routes and controllers must never perform domain operations (no model reads/writes, no business rules).

```
route (REST/MCP surface)
   → controller (transport-specific)
      → service (business logic + models)   ← the only layer with domain state
```

## Testing requirements

- Every module ships co-located unit tests at `<module>/test/**` run with `node --test`.
- Integration-level (package-level) tests live under the package and cover cross-package behavior.
- `apps/server` ships MUI-less API contract tests proving the vertical slice (health, identity, social routes), plus a co-located unit test for the system health service.
- `npm run test` at the repo root runs `turbo run test` then the boundary check — it is the one command that runs the whole test matrix locally.
- The real bring-up proof (`PORCHLIGHT_E2E=1`) is env-gated: it downloads the actual daemon binaries and runs the full hub (PORCH-003); run `npm run build` first, then `PORCHLIGHT_E2E=1 node --test packages/cli/test/bringup-e2e.test.js`. The default matrix stays deterministic without network.
- `npm run lint` (turbo lint) runs ESLint per workspace against the root flat config; `npm run typecheck` (turbo typecheck) typechecks TS workspaces. CI runs `turbo run lint typecheck build test --affected` on Node 24, scoped to changed workspaces plus their dependents.
- Published releases are verified with `node scripts/release/verify-release.mjs` — instructions in `docs/release-verification.md`.

## Enforcement (CI)

`npm run boundary` (or `node scripts/boundary-check.mjs`) fails the build on:

1. a cross-module import (a module reaching into another module's source tree);
2. a module importing another module's models (identity/social share zero models); or
3. a model shared between the identity, social, and home domains.

This check runs in CI on every push and pull request (`.github/workflows/ci.yml`).

## Contribution flow

1. Create an agent-owned branch off the repository default (`main`).
2. Make the change, add or update co-located tests, run `npm run test` and `npm run lint` locally and ensure both are green.
3. Open a pull request from the agent-owned branch onto `main`.
4. CI runs `turbo run lint typecheck build test --affected` (Node 24) plus the boundary check; merge once green.

Worktree policy: do not use git worktrees unless doing parallel work on the same machine; otherwise work directly in the repository checkout.

Post-merge hygiene: after code merges, check out `main` and pull the latest so local dev testing is not affected by a stale tree — a local tree that predates merged work can mislead defect discrimination (staleness of the local tree against merged `main` is what this prevents).

## License surface

MIT is the license of record. `LICENSE` sits at the repo root and rides the published payload; the one published package (`porchlight`, the root manifest) declares `"license": "MIT"` and `"publishConfig": { "access": "public" }`. Node engine floor is `>= 24` across the monorepo. Every `npm publish` runs with provenance (npm OIDC trusted publishing: the npm-publish workflow's `id-token: write` + the npmjs.com trusted-publisher binding; attested by the workflow's GitHub Actions OIDC token).

## Non-binding note

This contract governs the source layout and architecture of the Porchlight monorepo. It does not assert authority over the operator's local environment (machine, Node version) or over public-repository ownership/deployment decisions.
