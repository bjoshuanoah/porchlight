import { socialModels } from "../models.js";
import { canSeeGroup } from "./group.service.js";

/**
 * Notification service (PORCH-006 ac-3, PORCH-014): mention/reply triggers
 * land as MEMBER-scoped, content-free rows the client can poll. Payloads
 * are content-free by contract — ids and type only, never a comment body,
 * a caption, or any other content (zero-leak guarantee). Push transport
 * lives in client delivery.
 *
 * Origin containment holds at the notification surface itself (PORCH-014
 * ac-2): a notification is only ever composed for an active member of the
 * origin network, and a cross-origin reply trigger is refused here exactly
 * as every interaction surface refuses cross-origin writes.
 *
 * Group visibility holds at the same surface (PORCH-068 ac-5): a trigger
 * on a private-group post never composes a row — nor a push send — for a
 * network member who holds no membership in that group.
 */
export class NotificationService {
  /**
   * @param {object} deps
   * @param {import("@porchlight/shared").CollectionLike} deps.notifications
   * @param {import("./membership.service.js").MembershipService} deps.membership
   * @param {import("./push.service.js").PushService} [deps.push]
   *   PORCH-059: the push send pipeline — the mention/reply triggers below
   *   fan out to Web Push beside the content-free inbox row (read-side
   *   behavior unchanged).
   * @param {import("@porchlight/shared").CollectionLike} [deps.groups]
   *   PORCH-068: the group collection behind the private-group suppression.
   * @param {boolean} [deps.deliveryMode] — PORCH-243: the delivery-target
   *   option mode the jobs drawer's and Automations' recipient pickers
   *   ride (never the mention composer). The configuring member IS a
   *   valid recipient of their own job's notifications (the delivery
   *   law — the worked example notifies Brian through his own agent), so
   *   the session member stays a candidate and each row carries its
   *   identity (`self`) and its delivery-route state (`agentEnabled` —
   *   the eligibility law per recipient: enabled agent → agent-delivered;
   *   none → the plain notification). The default mention mode keeps the
   *   PORCH-070 shape exactly: the session member never mentions
   *   themself, rows stay name-only.
   * @param {(dids: string[]) => Promise<Array<{ did: string; hasAgent: boolean }>>} [deps.agentPresence]
   *   PORCH-243: the agent-plane presence seam the delivery-candidate
   *   mode resolves eligibility through (the hub injects it from the
   *   agent module's member-agent entity rows — presence IS the
   *   enablement law, no agent row means no enabled agent). Unwired, the
   *   row's `agentEnabled` degrades to null — a candidate without its
   *   state hint is honest; a manufactured one is not.
   */
  constructor({ notifications, membership, push = null, groups = null, agentPresence = null }) {
    this.notifications = notifications;
    this.membership = membership;
    this.push = push ?? null;
    this.groups = groups;
    this.agentPresence = typeof agentPresence === "function" ? agentPresence : null;
    this.models = socialModels;
  }

  /**
   * PORCH-068 ac-5: does this recipient get a trigger on this post? A
   * post outside every group does; on a private-group post only the
   * group's members do. Missing group collection (wiring gap) fails
   * closed: no trigger composes.
   */
  async #triggerReaches({ post, memberId }) {
    if (!post?.groupId) return true;
    if (!this.groups) return false;
    return canSeeGroup(await this.groups.findOne({ _id: post.groupId }), memberId);
  }

  /**
   * Fan-out for a comment: mention notifications to every mentioned member
   * (never the author), plus a reply notification to the parent's author —
   * skipped when a mention already reached them. Content-free payloads for
   * every recipient. Composition refuses a cross-origin parent. Recipients
   * who may not see the trigger's private-group post receive nothing.
   */
  async forComment({ comment, parent, mentions, post = null }) {
    if (parent !== null && parent.networkId !== comment.networkId) {
      // Containment at the notification surface (ac-2): a reply trigger whose
      // parent lives on another origin is refused, never composed across
      // origins — the same containment every interaction write enforces.
      throw typedError("E_NOTIFICATION_CROSS_ORIGIN", "Notifications cannot reach across networks.");
    }
    const triggerPost = post ?? null;
    const mentioned = new Set(mentions.filter((memberId) => memberId !== comment.authorDid));
    for (const memberId of mentioned) {
      if (!(await this.#triggerReaches({ post: triggerPost, memberId }))) continue;
      await this.record({
        networkId: comment.networkId,
        memberId,
        type: "mention",
        postId: comment.postId,
        commentId: comment._id,
        actorDid: comment.authorDid,
        // PORCH-115 excerpt law: a mention excerpts the mentioning text —
        // the comment carrying the mention rides the PUSH plaintext only
        // (the inbox row below stays content-free).
        excerpt: comment.body,
      });
    }
    if (
      parent !== null && parent.authorDid !== comment.authorDid && !mentioned.has(parent.authorDid) &&
      (await this.#triggerReaches({ post: triggerPost, memberId: parent.authorDid }))
    ) {
      await this.record({
        networkId: comment.networkId,
        memberId: parent.authorDid,
        type: "reply",
        postId: comment.postId,
        commentId: comment._id,
        actorDid: comment.authorDid,
        // The recipient authored the target (their comment was replied to):
        // the bounded excerpt of the triggering reply rides the PUSH
        // plaintext only (ac-3) — the inbox row below stays content-free.
        excerpt: comment.body,
      });
    }
  }

  /**
   * Insert one content-free notification row for the recipient. Refuses
   * non-member targeting (ac-2): the recipient must hold an active
   * membership in the origin network, or nothing is composed. `excerpt`
   * (optional) rides the PUSH plaintext only — the stored row stays
   * content-free (ids and type only).
   */
  async record({ networkId, memberId, type, postId, commentId = null, actorDid = null, excerpt = null }) {
    if (!networkId || !memberId || !type || !postId) {
      const error = new Error("networkId, memberId, type, postId required");
      error.code = "E_NOTIFICATION_REQUIRED";
      throw error;
    }
    const membership = await this.membership.activeMembership({ networkId, did: memberId });
    if (!membership) {
      throw typedError("E_NOTIFICATION_NOT_MEMBER", "Notification targets must be members of this network.");
    }
    const row = {
      _id: `ntf_${crypto.randomUUID()}`,
      networkId,
      memberId,
      type,
      postId,
      commentId,
      actorDid,
      createdAt: new Date().toISOString(),
    };
    await this.notifications.insertOne(row);
    // PORCH-059: beside the content-free row, the same trigger fans out to
    // Web Push through the send pipeline (live membership + settings at
    // send time; pipeline errors never surface here — log-only there).
    await this.push?.notify({
      networkId,
      type,
      targetDids: [memberId],
      postId,
      commentId,
      actorDid,
      excerpt,
    });
    return row;
  }

  /**
   * The member's own inbox at the origin, newest first.
   */
  async inbox({ accessToken } = {}) {
    if (!accessToken) {
      throw typedError("E_MUST_SIGN_IN", "Sign in to your membership to see your notifications.");
    }
    const perimeter = await this.membership.verifyAccessToken(accessToken, { surface: "notification.inbox" });
    if (!perimeter) {
      throw typedError("E_NOT_PERMITTED", "This action is not available to you in this network.");
    }
    const { networkId, did } = {
      networkId: perimeter.membership.networkId,
      did: perimeter.session.did,
    };
    const rows = await this.notifications.find({ networkId, memberId: did });
    rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    // Content-free by contract: ids, type, actor, timestamps — nothing else.
    return { notifications: rows.map((row) => ({
      _id: row._id,
      type: row.type,
      postId: row.postId,
      commentId: row.commentId,
      actorDid: row.actorDid,
      createdAt: row.createdAt,
    })), did };
  }

  /**
   * Mention autocomplete (PORCH-014 ac-2): resolves against ORIGIN
   * membership only. The token's single network scope is the only roster
   * ever searched; members of any other network are invisible here, and no
   * content rides the candidates — membership identity fields only.
   * @param {object} deps
   * @param {string} [deps.accessToken]
   * @param {string} [deps.q] substring filter on the family-facing member name
   *   (PORCH-037: autocomplete keys on the name, never on an identifier)
   * @param {boolean} [deps.deliveryMode] PORCH-243: the recipient-picker
   *   option mode — the session member stays a candidate and every row
   *   carries `self` + `agentEnabled` (see the constructor deps).
   */
  async mentionCandidates({ accessToken, q, deliveryMode = false } = {}) {
    if (!accessToken) {
      throw typedError("E_MUST_SIGN_IN", "Sign in to your membership to mention someone.");
    }
    const perimeter = await this.membership.verifyAccessToken(accessToken, { surface: "notification.suggest" });
    if (!perimeter) {
      throw typedError("E_NOT_PERMITTED", "This action is not available to you in this network.");
    }
    const networkId = perimeter.membership.networkId;
    const selfDid = perimeter.session.did;
    // PORCH-243: the delivery-target mode keeps the session member in the
    // roster — the configuring member is a first-class recipient of their
    // own job's notifications. The default mention mode keeps PORCH-070's
    // answer: the session member never mentions themself.
    const rows = (await this.membership.listMembers({ networkId }))
      .filter((row) => row.state === "active" && (deliveryMode || row.did !== selfDid));
    const names = await this.membership.attributionNames({ networkId, dids: rows.map((row) => row.did) });
    const query = typeof q === "string" ? q.trim().toLowerCase() : "";
    // PORCH-243: the delivery-mode rows carry their delivery-route state —
    // the eligibility law the delivery routing resolves against, rendered
    // per candidate (enabled agent → agent-delivered; none → the plain
    // notification). The presence seam degrades alone: an unreachable
    // read leaves the state null, never a manufactured hint.
    let presence = null;
    if (deliveryMode && this.agentPresence && rows.length > 0) {
      try {
        presence = await this.agentPresence(rows.map((row) => row.did));
      } catch {
        presence = null;
      }
    }
    const withAgent = new Set(Array.isArray(presence) ? presence.filter((row) => row?.hasAgent === true).map((row) => row.did) : []);
    const candidates = rows
      .map((row) => ({
        did: row.did,
        name: names.get(String(row.did))?.name ?? null,
        role: row.role,
        admittedAt: row.admittedAt,
        ...(deliveryMode ? { self: row.did === selfDid, agentEnabled: presence != null ? withAgent.has(row.did) : null } : {}),
      }))
      .filter((candidate) => query === "" || (candidate.name !== null && candidate.name.toLowerCase().includes(query)))
      .sort((a, b) => {
        const names = (a.name ?? "").localeCompare(b.name ?? "");
        return names !== 0 || a.did === b.did ? names : a.did < b.did ? -1 : 1;
      });
    return { candidates };
  }
}

function typedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export default NotificationService;