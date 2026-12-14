let OnOffClient;

let LevelControlClient;
let behaviorsReady;

const CAPABILITY_COMMANDS = {
  switch: ["turnOn", "turnOff"],
  light: ["turnOn", "turnOff", "setLevel"],
};

/**
 * Matter multi-admin adapter for the hub-side controller. The controller and
 * peer are injected so the adapter contract is testable without radio/LAN
 * hardware; production creates them with createMatterController().
 */
export class MatterAdapter {
  name = "matter";
  #controller;
  #controllerFactory;
  #peers = new Map();
  #reports = new Set();
  #now;
  #hydrated = false;

  constructor({ controller, now = () => new Date().toISOString() } = {}) {
    if (!controller || (typeof controller !== "function" && typeof controller.then !== "function"
      && (!controller.peers?.forDescriptor || typeof controller.peers.commission !== "function"))) {
      throw new TypeError("Matter controller must implement the matter.js peer commissioning API.");
    }
    if (typeof controller === "function") this.#controllerFactory = controller;
    else this.#controller = Promise.resolve(controller);
    this.#now = now;
  }

  async #ready() {
    if (!this.#controller) this.#controller = Promise.resolve().then(() => this.#controllerFactory());
    const controller = await this.#controller;
    await loadMatterBehaviors();
    if (!controller?.peers?.forDescriptor || typeof controller.peers.commission !== "function") {
      throw new TypeError("Matter controller must implement the matter.js peer commissioning API.");
    }
    if (!this.#hydrated) {
      for (const peer of controller.peers.commissioned ?? []) {
        if (!peer.lifecycle?.isConnected) await peer.start();
        const binding = matterBinding(peer.id);
        const record = { peer, capabilities: readCapabilities(peer), binding };
        this.#peers.set(binding, record);
        this.#watchReports(record);
      }
      this.#hydrated = true;
    }
    return controller;
  }

  async commission({ address, pairingCode, onProgress = () => {} } = {}) {
    const { ip, port } = parseAddress(address);
    if (typeof pairingCode !== "string" || !/^\d{11}$/.test(pairingCode)) {
      throw matterError("E_MATTER_INVALID_CODE", "Enter the 11-digit pairing code shown by the device.");
    }
    let binding = null;

    let peer;
    try {
      await loadMatterBehaviors();
      const controller = await this.#ready();
      onProgress("pairing");
      peer = await controller.peers.forDescriptor({ addresses: [{ ip, port, type: "udp" }] });
      binding = matterBinding(peer.id);
      if (peer.lifecycle?.isCommissioned || this.#peers.has(binding)) {
        throw matterError("E_MATTER_ALREADY_COMMISSIONED", "This Matter device is already connected to Porchlight.");
      }
      await peer.commission({ pairingCode, autoSubscribe: true });
      onProgress("setting-up");
      await peer.start();
      const capabilities = readCapabilities(peer);
      if (capabilities.length === 0) throw matterError("E_MATTER_UNSUPPORTED", "This device did not report supported Porchlight controls.");
      const record = { peer, capabilities, binding, address: `${ip}:${port}` };
      this.#peers.set(binding, record);
      this.#watchReports(record);
      onProgress("confirming");
      const state = await this.readState({ device: { adapter: { binding } } });
      onProgress("confirmed");
      return { binding, capabilities, state: state.state, at: state.at, peerId: peer.id };
    } catch (cause) {
      this.#peers.delete(binding);
      if (peer) {
        try {
          if (peer.lifecycle?.isCommissioned && peer.lifecycle?.isConnected) await peer.decommission();
          else await peer.delete();
        } catch {
          try { await peer.delete(); } catch { /* retain the original failure */ }
        }
      }
      throw classifyCommissioningError(cause);
    }
  }

  async commandsFor(device) {
    return (device.capabilities ?? []).flatMap((capability) => CAPABILITY_COMMANDS[capability] ?? []);
  }

  supportsCommand({ device, command }) {
    return (device.capabilities ?? []).includes("light") && /^setLevel:(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-4])$/.test(command);
  }

  async send({ device, command }) {
    await this.#ready();
    const peer = this.#resolve(device);
    const endpoints = matterEndpoints(peer);
    let acted = false;
    for (const endpoint of endpoints) {
      if (command === "turnOn" && hasBehavior(endpoint, OnOffClient)) {
        await endpoint.commandsOf(OnOffClient).on();
        acted = true;
      } else if (command === "turnOff" && hasBehavior(endpoint, OnOffClient)) {
        await endpoint.commandsOf(OnOffClient).off();
        acted = true;
      }
      const levelCommand = /^setLevel:(\d+)$/.exec(command);
      if (levelCommand && hasBehavior(endpoint, LevelControlClient)) {
        const level = Number(levelCommand[1]);
        if (level > 254) throw matterError("E_VALIDATION", "Choose a brightness from 0 to 254.");
        await endpoint.commandsOf(LevelControlClient).moveToLevel({ level, transitionTime: 0, optionsMask: {}, optionsOverride: {} });
        acted = true;
      }
    }
    if (!acted) throw matterError("E_DEVICE_UNREACHABLE", `${device.name} does not support that control.`);
    return this.readState({ device });
  }

  async readState({ device }) {
    await this.#ready();
    const peer = this.#resolve(device);
    const state = {};
    for (const endpoint of matterEndpoints(peer)) {
      if (hasBehavior(endpoint, OnOffClient)) {
        const value = endpoint.stateOf(OnOffClient).onOff;
        if (typeof value === "boolean") state.on = value;
      }
      if (hasBehavior(endpoint, LevelControlClient)) {
        const value = endpoint.stateOf(LevelControlClient).currentLevel;
        if (Number.isFinite(value)) state.level = value;
      }
    }
    if (!Object.keys(state).length) throw matterError("E_DEVICE_UNREACHABLE", `${device.name} did not report its current state.`);
    return { state, at: this.#now() };
  }

  onReport(handler) {
    if (typeof handler !== "function") throw new TypeError("Matter report handler must be a function.");
    this.#reports.add(handler);
    return () => this.#reports.delete(handler);
  }

  async rollback(binding) {
    const record = this.#peers.get(binding);
    if (!record) return false;
    this.#peers.delete(binding);
    if (record.peer.lifecycle?.isConnected) await record.peer.decommission();
    else await record.peer.delete();
    return true;
  }

  async close() {
    if (this.#controller) {
      const controller = await this.#controller;
      await controller.close();
    }
    this.#peers.clear();
  }

  #resolve(device) {
    const row = this.#peers.get(device?.adapter?.binding);
    if (!row) throw matterError("E_DEVICE_UNREACHABLE", `${device?.name ?? "This Matter device"} is not connected to the hub.`);
    if (row.peer.lifecycle?.isConnected === false) throw matterError("E_DEVICE_UNREACHABLE", `${device.name} is offline; its last confirmed state is shown.`);
    return row.peer;
  }

  #watchReports({ peer, binding }) {
    // matter.js subscriptions keep peer state current; this observable emits
    // only remote attribute changes, not local command assumptions.
    for (const endpoint of matterEndpoints(peer)) {
      for (const [Behavior, field] of [[OnOffClient, "onOff"], [LevelControlClient, "currentLevel"]]) {
        if (!hasBehavior(endpoint, Behavior)) continue;
        const event = endpoint.eventsOf(Behavior)?.[`${field}$Changed`];
        event?.on?.(() => {
          const value = endpoint.stateOf(Behavior)[field];
          if (value === undefined) return;
          const state = { [field === "onOff" ? "on" : "level"]: value };
          for (const handler of this.#reports) handler({ deviceRef: binding, state, source: "physical" });
        });
      }
    }
  }
}

/** Create and start a matter.js controller using its persisted hub-local fabric. */
export async function createMatterController({
  id = "porchlight-controller",
  adminFabricLabel = "Porchlight",
  adminVendorId = process.env.PORCHLIGHT_MATTER_VENDOR_ID ? Number(process.env.PORCHLIGHT_MATTER_VENDOR_ID) : null,
  storagePath,
} = {}) {
  if (!Number.isInteger(adminVendorId) || adminVendorId < 1 || adminVendorId >= 0xfff1) {
    throw matterError("E_MATTER_VENDOR_ID_REQUIRED", "Set PORCHLIGHT_MATTER_VENDOR_ID to Porchlight's assigned CSA vendor ID before enabling Matter.");
  }
  if (storagePath) {
    const { mkdir, chmod } = await import("node:fs/promises");
    await mkdir(storagePath, { recursive: true, mode: 0o700 });
    await chmod(storagePath, 0o700);
    const { config } = await import("@matter/nodejs/config");
    config.defaultStoragePath = storagePath;
  }
  const [{ ServerNode, ControllerBehavior }, { FabricAuthority }, { BasicInformationServer }] = await Promise.all([
    import("@matter/main"),
    import("@matter/protocol"),
    import("@matter/main/behaviors/basic-information"),
  ]);
  const controller = await ServerNode.create(
    ServerNode.RootEndpointWithoutGroupcast.with(ControllerBehavior),
    { id, commissioning: { enabled: false }, controller: { adminFabricLabel }, network: { autoStartCommissionedPeers: true } },
  );
  try {
    await controller.setStateOf(BasicInformationServer, { vendorId: adminVendorId, vendorName: "Porchlight" });
    const fabricAuthority = await controller.env.load(FabricAuthority);
    await fabricAuthority.defaultFabric({ adminFabricLabel, adminVendorId });
    await controller.start();
    return controller;
  } catch (cause) {
    await controller.close();
    throw cause;
  }
}

async function loadMatterBehaviors() {
  if (!behaviorsReady) {
    behaviorsReady = Promise.all([
      import("@matter/main/behaviors/on-off"),
      import("@matter/main/behaviors/level-control"),
    ]).then(([onOff, levelControl]) => {
      OnOffClient = onOff.OnOffClient;
      LevelControlClient = levelControl.LevelControlClient;
    });
  }
  await behaviorsReady;
}

function matterBinding(peerId) {
  if (peerId === undefined || peerId === null || String(peerId).length === 0) {
    throw matterError("E_MATTER_INVALID_PEER", "The Matter controller did not assign this device a local identity.");
  }
  return `matter:${String(peerId)}`;
}

function readCapabilities(peer) {
  const capabilities = new Set();
  for (const endpoint of matterEndpoints(peer)) {
    if (hasBehavior(endpoint, OnOffClient)) capabilities.add("switch");
    if (hasBehavior(endpoint, LevelControlClient)) capabilities.add("light");
  }
  return [...capabilities];
}

function matterEndpoints(peer) {
  const endpoints = [peer];
  const parts = peer.parts;
  if (parts?.values) endpoints.push(...parts.values());
  else if (parts?.[Symbol.iterator]) endpoints.push(...parts);
  return endpoints;
}

function hasBehavior(endpoint, behavior) {
  try { return endpoint.behaviors?.has?.(behavior) === true || endpoint.stateOf(behavior) !== undefined; }
  catch { return false; }
}

function parseAddress(value) {
  const address = String(value ?? "");
  let ip;
  let port = 5540;
  if (address.startsWith("[")) {
    const close = address.indexOf("]");
    if (close < 0) throw matterError("E_VALIDATION", "The discovered Matter device address is invalid.");
    ip = address.slice(1, close);
    if (address.slice(close + 1)) {
      if (!address.slice(close + 1).startsWith(":")) throw matterError("E_VALIDATION", "The discovered Matter device address is invalid.");
      port = Number(address.slice(close + 2));
    }
  } else {
    const firstColon = address.indexOf(":");
    const lastColon = address.lastIndexOf(":");
    if (firstColon !== lastColon) {
      ip = address;
    } else if (lastColon >= 0) {
      ip = address.slice(0, lastColon);
      port = Number(address.slice(lastColon + 1));
    } else {
      ip = address;
    }
  }
  if (!ip || !/^[\da-fA-F:.]+$/.test(ip) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw matterError("E_VALIDATION", "The discovered Matter device address is invalid.");
  }
  return { ip, port };
}

function classifyCommissioningError(cause) {
  if (cause?.code) return cause;
  const text = String(cause?.message ?? cause ?? "").toLowerCase();
  if (/passcode|pairing code|wrong code/.test(text)) return matterError("E_MATTER_WRONG_CODE", "That pairing code was not accepted. Check the code on the device and try again.", cause);
  if (/window|commissioning.*closed|not commissionable/.test(text)) return matterError("E_MATTER_WINDOW_CLOSED", "The device's pairing window closed. Open pairing mode again, then retry.", cause);
  return matterError("E_MATTER_UNREACHABLE", "The device stopped answering. Check that it is powered and in range, then retry.", cause);
}

function matterError(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}
