/**
 * Content controller (PORCH-006). Transport-specific only: extracts the
 * Bearer membership token and the signed payload from HTTP, delegates the
 * domain to the services, and maps typed errors to plain-language HTTP.
 * Routes and controllers must not perform domain operations.
 *
 * Origin scoping note: every surface here is token-derived. The membership
 * token carries exactly one network scope; the services make that scope the
 * only origin a request can touch, so no route path carries the origin and
 * no endpoint accepts an interaction across origins.
 */
export class ContentController {
  /**
   * @param {object} deps
   * @param {import("../services/post.service.js").PostService} deps.posts
   * @param {import("../services/interaction.service.js").InteractionService} deps.interactions
   * @param {import("../services/notification.service.js").NotificationService} deps.notifications
   * @param {import("../services/realtime.service.js").RealtimeService} [deps.realtime]
   *   PORCH-047: the real-time surface (REST catch-up read). Absent on
   *   assemblies built before an assembled realtime service exists.
   * @param {import("../services/link-preview.service.js").LinkPreviewService} [deps.previews]
   *   Link previews (PORCH-052): the compose-time URL resolution surface.
   * @param {import("../services/usage.service.js").EmojiUsageService} [deps.usage]
   *   PORCH-120: the account-level emoji usage memory (the Frequently Used
   *   read surface).
   */
  constructor({ posts, interactions, notifications, realtime, previews, usage = null }) {
    this.posts = posts;
    this.interactions = interactions;
    this.notifications = notifications;
    this.previews = previews ?? null;
    this.realtime = realtime ?? null;
    this.usage = usage;
  }

  /**
   * POST /previews/resolve — the compose-time preview resolution surface
   * (PORCH-052 ac-3): the hub resolves one pasted URL with bounded fetch
   * and answers with the preview record OR the plain-link degrade. Member
   * devices never fetch third-party metadata; submit is never blocked by
   * a resolution result.
   */
  resolvePreview = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () => this.previews.resolve({ accessToken: this.bearer(req), payload, signature }));
  };

  /** POST /posts — signed post creation (ac-1; cross-post via crossPostRef, ac-2). */
  createPost = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () => this.posts.create({ accessToken: this.bearer(req), payload, signature }));
  };

  /** GET /posts — the origin network's timeline read (members only). */
  listPosts = async (req, res) => {
    return this.#delegate(res, () => this.posts.list({ accessToken: this.bearer(req) }));
  };

  /** GET /posts/:postId — member post view (no rank inputs, no vote data). */
  getPost = async (req, res) => {
    return this.#delegate(res, () =>
      this.posts.get({ accessToken: this.bearer(req), postId: req.params?.postId }),
    );
  };

  /** POST /posts/:postId/comments — signed comment (ac-3). */
  comment = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () =>
      this.interactions.comment({ accessToken: this.bearer(req), payload, signature }),
    );
  };

  /** GET /posts/:postId/comments — member thread read. */
  listComments = async (req, res) => {
    return this.#delegate(res, () =>
      this.interactions.commentThread({ accessToken: this.bearer(req), postId: req.params?.postId }),
    );
  };

  /** POST /posts/:postId/reactions — signed open-vocabulary reaction (ac-4). */
  react = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () =>
      this.interactions.react({ accessToken: this.bearer(req), payload, signature }),
    );
  };

  /** GET /posts/:postId/reactions — as-authored emoji values. */
  listReactions = async (req, res) => {
    return this.#delegate(res, () =>
      this.interactions.reactionsFor({ accessToken: this.bearer(req), postId: req.params?.postId }),
    );
  };

  /** DELETE /posts/:postId/reactions — signed removal of one of the member's own reactions (PORCH-036 ac-3). */
  unreact = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () =>
      this.interactions.unreact({ accessToken: this.bearer(req), payload, signature }),
    );
  };

  /**
   * GET /usage — the caller's own account-level frequently-used emoji order
   * (PORCH-120). Token-derived identity scoping: the read can only ever
   * touch the caller's list; the served shape is the emoji list alone (no
   * counts ride the usage wire).
   */
  usageList = async (req, res) => {
    return this.#delegate(res, () => this.usage.list({ accessToken: this.bearer(req) }));
  };

  /** POST /posts/:postId/votes — signed changeable private vote (ac-4). */
  vote = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () =>
      this.interactions.vote({ accessToken: this.bearer(req), payload, signature }),
    );
  };

  /** DELETE /posts/:postId/votes — the signed un-vote clear ride (PORCH-113): the member's own vote row leaves. */
  unvote = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () =>
      this.interactions.unvote({ accessToken: this.bearer(req), payload, signature }),
    );
  };

  /** DELETE /posts/:postId — author-signed post deletion with cascade (ac-5). */
  deletePost = async (req, res) => {
    return this.#delegate(res, () =>
      this.posts.deletePost({
        accessToken: this.bearer(req),
        postId: req.params?.postId,
        signature: req.body?.signature,
      }),
    );
  };

  /** PUT /posts/:postId — the author's signed text edit, one field (PORCH-093 ac-4; PORCH-157 consolidation). */
  editPost = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () =>
      this.posts.editPost({ accessToken: this.bearer(req), postId: req.params?.postId, payload, signature }),
    );
  };

  /** PUT /posts/:postId/comments/:commentId — the author's signed text edit (PORCH-093 ac-4). */
  editComment = async (req, res) => {
    const { payload, signature } = req.body ?? {};
    return this.#delegate(res, () =>
      this.interactions.editComment({
        accessToken: this.bearer(req),
        postId: req.params?.postId,
        commentId: req.params?.commentId,
        payload,
        signature,
      }),
    );
  };

  /** DELETE /posts/:postId/comments/:commentId — signed comment delete with tree cascade (PORCH-093 ac-1). */
  deleteComment = async (req, res) => {
    return this.#delegate(res, () =>
      this.interactions.deleteComment({
        accessToken: this.bearer(req),
        postId: req.params?.postId,
        commentId: req.params?.commentId,
        signature: req.body?.signature,
      }),
    );
  };

  /** DELETE /me/content — the member's signed deletion sweep at the origin (ac-5). */
  sweepMemberContent = async (req, res) => {
    return this.#delegate(res, () =>
      this.posts.memberContentSweep({ accessToken: this.bearer(req), signature: req.body?.signature }),
    );
  };

  /** GET /notifications — the member's content-free inbox (ac-3). */
  inbox = async (req, res) => {
    return this.#delegate(res, () => this.notifications.inbox({ accessToken: this.bearer(req) }));
  };

  /**
   * GET /events?since=<cursor> — PORCH-047 REST catch-up: the returning
   * device's missed deltas replayed since its own cursor; `stale: true`
   * when the delta predates the replay window (the client falls back to
   * the plain REST reads with the freshness note). Events carry content
   * only — the payload-privacy contract holds on this surface too.
   */
  catchUp = async (req, res) => {
    return this.#delegate(res, () =>
      this.realtime
        ? this.realtime.catchUp({ accessToken: this.bearer(req), since: req.query?.since ?? null })
        : Promise.reject(
            Object.assign(new Error("Real-time delivery is not assembled on this hub."), { code: "E_NOT_PERMITTED" }),
          ),
    );
  };

  /**
   * GET /mentions/candidates?q= — mention autocomplete (PORCH-014 ac-2),
   * resolved against origin membership only; token's network is the only
   * roster ever searched.
   */
  mentionCandidates = async (req, res) => {
    return this.#delegate(res, () =>
      this.notifications.mentionCandidates({
        accessToken: this.bearer(req),
        q: req.query?.q,
        // PORCH-243: the delivery-target option mode the jobs drawer's and
        // Automations' recipient pickers request explicitly (`delivery=1`).
        deliveryMode: req.query?.delivery === "1" || req.query?.delivery === "true",
      }),
    );
  };

  bearer(req) {
    const header = req.headers?.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
  }

  async #delegate(res, work) {
    try {
      const result = await work();
      return res.status(200).json(result ?? { ok: true });
    } catch (error) {
      return this.memberError(res, error);
    }
  }

  /**
   * Member-facing error mapping: typed errors carry plain-language
   * messages; unknown codes never leak raw internals.
   */
  memberError(res, error) {
    const statusByCode = {
      E_MUST_SIGN_IN: 401,
      E_NOT_PERMITTED: 403,
      E_SIGNATURE_REQUIRED: 403,
      E_SIGNATURE_INVALID: 403,
      E_DEVICE_NOT_ENROLLED: 403,
      E_DEVICE_REQUIRED: 400,
      E_NOT_A_MEMBER: 403,
      E_POST_NOT_FOUND: 404,
      E_TYPE_REQUIRED: 400,
      E_BODY_REQUIRED: 400,
      E_MEDIA_REQUIRED: 400,
      E_COMMENT_BODY_REQUIRED: 400,
      E_PARENT_UNKNOWN: 400,
      E_REPLY_TOO_DEEP: 400,
      E_MENTION_INVALID: 400,
      E_MENTION_NOT_MEMBER: 400,
      E_EMOJI_REQUIRED: 400,
      E_REACTION_EXISTS: 409,
      E_REACTION_SUBJECT_INVALID: 400,
      E_INVALID_VOTE: 400,
      E_VOTE_NOT_HELD: 400,
      E_PREVIEW_URL_REQUIRED: 400,
      E_PREVIEW_FETCH_FAILED: 502,
      E_PREVIEW_CONTENT_TYPE: 415,
      E_PREVIEW_TOO_LARGE: 413,
      E_PREVIEW_REDIRECTS: 502,
      E_PREVIEW_HOST_PRIVATE: 422,
      E_GROUP_UNKNOWN: 404,
      E_GROUP_NOT_MEMBER: 403,
      E_NOTIFICATION_NOT_MEMBER: 403,
      E_NOTIFICATION_CROSS_ORIGIN: 403,
      E_COMMENT_NOT_FOUND: 404,
      E_COMMENT_DELETE_NOT_PERMITTED: 403,
      E_COMMENT_EDIT_NOT_AUTHOR: 403,
      E_EDIT_NOT_AUTHOR: 403,
      E_EDIT_MEDIA_IMMUTABLE: 400,
      E_EDIT_TYPE_IMMUTABLE: 400,
      E_EDIT_EMPTY: 400,
      // The retired caption/body keys refuse loudly (PORCH-157): a stale
      // composer's write is a bad request, never hub trouble.
      E_LEGACY_TEXT_KEY: 400,
      E_EDIT_LEGACY_TEXT_KEY: 400,
      E_MEDIA_UNCOMMITTED: 422,
    };
    const status = statusByCode[error.code] ?? 500;
    const message =
      status === 500
        ? "Something went wrong on the hub. Try again, or contact the network owner."
        : error.message;
    res.status(status).json({ error: message, code: error.code ?? "E_INTERNAL" });
  }
}

export default ContentController;