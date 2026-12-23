/**
 * The member conversation channel registry (PORCH-165). Pure transport:
 * subscriber channels are keyed by the member's OWN DID (the fan-out key
 * the conversation envelopes carry) and each channel id, so one member's
 * live turn reaches every subscribed session of THAT member — and nothing
 * else. No domain behavior, no identity import, no persistence.
 */

/** One subscribed transport channel: a live emit handle (socket-side). */
export interface MemberChannel {
  emit: (envelope: unknown) => void;
}

/** The registry contract the gateway and the conversation fan-out share. */
export interface MemberChannelRegistry {
  /** Register (or replace) the channel `id` under the member's key. */
  subscribe(input: { did: string; id: string; emit: (envelope: unknown) => void }): void;
  /** Drop the channel id wherever it is subscribed (disconnect cleanup). */
  unsubscribe(channelId: string): void;
  /** Deliver an envelope to every subscribed session of one member. */
  fanout(did: string, envelope: unknown): void;
  /**
   * PORCH-304: deliver an envelope to every subscribed session regardless
   * of key — the setup progress fan-out is a shared hub-wide surface (one
   * progress record, both front doors), so its writes fan to all
   * subscribers of the setup registry.
   */
  fanoutAll(envelope: unknown): void;
  /** How many channels are subscribed for a member (diagnostics/test seam). */
  count(did: string): number;
}

export function createMemberChannelRegistry(): MemberChannelRegistry {
  const byDid = new Map<string, Map<string, MemberChannel>>();
  return {
    subscribe({ did, id, emit }) {
      if (typeof did !== "string" || did.length === 0 || typeof id !== "string" || id.length === 0) return;
      let channels = byDid.get(did);
      if (!channels) {
        channels = new Map();
        byDid.set(did, channels);
      }
      channels.set(id, { emit });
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
        // One channel's delivery failure never starves the member's other
        // sessions (a dead socket drops out on its own disconnect cleanup).
        try {
          channel.emit(envelope);
        } catch {
          // transport-local delivery failure; the channel unsubscribes itself
        }
      }
    },
    count(did) {
      return byDid.get(did)?.size ?? 0;
    },
    fanoutAll(envelope) {
      for (const channels of byDid.values()) {
        for (const channel of channels.values()) {
          try {
            channel.emit(envelope);
          } catch {
            // transport-local delivery failure; the channel unsubscribes itself
          }
        }
      }
    },
  };
}
