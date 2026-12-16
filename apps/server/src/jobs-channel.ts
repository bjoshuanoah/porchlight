/**
 * The jobs live-event channel registry (PORCH-201). Pure transport: the
 * jobs engine's emit envelopes fan out over subscriber channels keyed by
 * the owner's OWN DID (the fan-out key the engine envelopes carry —
 * `ownerId`), so one member's job events reach every subscribed session of
 * THAT member — and nothing else. Entries carrying the "all-jobs" scope
 * (the owner's Automations surface, PORCH-203) ride `fanoutAll` instead —
 * they receive EVERY owner's envelopes and never double-receive their own
 * through `fanout`. No domain behavior, no identity import, no persistence.
 */

/** One subscribed transport channel: a live emit handle (socket-side). */
export interface JobChannel {
  emit: (envelope: unknown) => void;
  /** The channel's delivery scope: own-owner entries get `fanout`; the
   *  cross-owner Automations surface ("all-jobs", PORCH-203) gets
   *  `fanoutAll` only. */
  scope: string;
}

/** The registry contract the gateway and the jobs emit closure share. */
export interface JobChannelRegistry {
  /** Register (or replace) the channel `id` under the owner's key. */
  subscribe(input: { did: string; id: string; emit: (envelope: unknown) => void; scope?: string | null }): void;
  /** Drop the channel id wherever it is subscribed (disconnect cleanup). */
  unsubscribe(channelId: string): void;
  /** Deliver an envelope to every subscribed session of one owner. */
  fanout(did: string, envelope: unknown): void;
  /** Deliver an envelope to every "all-jobs" scoped channel (any owner's). */
  fanoutAll(envelope: unknown): void;
  /** How many channels are subscribed for an owner (diagnostics/test seam). */
  count(did: string): number;
}

export function createJobChannelRegistry(): JobChannelRegistry {
  const byDid = new Map<string, Map<string, JobChannel>>();
  const deliver = (channel: JobChannel, envelope: unknown) => {
    // One channel's delivery failure never starves the other sessions (a
    // dead socket drops out on its own disconnect cleanup).
    try {
      channel.emit(envelope);
    } catch {
      // transport-local delivery failure; the channel unsubscribes itself
    }
  };
  return {
    subscribe({ did, id, emit, scope }) {
      if (typeof did !== "string" || did.length === 0 || typeof id !== "string" || id.length === 0) return;
      let channels = byDid.get(did);
      if (!channels) {
        channels = new Map();
        byDid.set(did, channels);
      }
      channels.set(id, { emit, scope: typeof scope === "string" && scope.length > 0 ? scope : "member" });
    },
    unsubscribe(channelId) {
      for (const [did, channels] of byDid) {
        if (channels.delete(channelId) && channels.size === 0) byDid.delete(did);
      }
    },
    fanout(did, envelope) {
      const channels = byDid.get(did);
      if (!channels) return;
      for (const channel of channels.values()) {
        // The all-jobs scope delivers through `fanoutAll` only — a channel
        // carrying it never receives its own owner's `fanout` a second time.
        if (channel.scope === "all-jobs") continue;
        deliver(channel, envelope);
      }
    },
    fanoutAll(envelope) {
      for (const channels of byDid.values()) {
        for (const channel of channels.values()) {
          if (channel.scope !== "all-jobs") continue;
          deliver(channel, envelope);
        }
      }
    },
    count(did) {
      return byDid.get(did)?.size ?? 0;
    },
  };
}
