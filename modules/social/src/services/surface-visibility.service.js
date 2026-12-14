const SURFACES = new Set(["home", "security"]);

/** Owner-controlled entry-point visibility; this never grants or denies surface scopes. */
export class SurfaceVisibilityService {
  constructor({ readConfig, writeConfig, audit, realtime, now = () => new Date().toISOString() }) {
    this.readConfig = readConfig;
    this.writeConfig = writeConfig;
    this.audit = audit;
    this.realtime = realtime;
    this.now = now;
  }

  async get() {
    const config = await this.readConfig();
    return { home: config?.home === true, security: config?.security === true };
  }

  async set({ networkId, did, surface, enabled }) {
    if (!SURFACES.has(surface) || typeof enabled !== "boolean") {
      const error = new Error("Choose Home or Security and turn its visibility on or off.");
      error.code = "E_SURFACE_VISIBILITY_INVALID";
      throw error;
    }
    const current = await this.get();
    const oldValue = current[surface];
    if (oldValue === enabled) return { ...current };
    const next = { ...current, [surface]: enabled };
    await this.writeConfig(next);
    const at = this.now();
    await this.audit.record({
      networkId,
      did,
      action: "surface_visibility",
      detail: { actor: did, surface, old: oldValue, new: enabled, timestamp: at },
    });
    await this.realtime?.broadcastControl(networkId, {
      type: "surface.visibility.updated",
      content: { surface, enabled },
      createdAt: at,
    });
    return next;
  }
}
