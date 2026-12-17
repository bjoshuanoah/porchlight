/**
 * PORCH-187: the migration fallback storage seam. A running hub always owns
 * the domain store, so a hub that has not explicitly injected the optimized
 * Mongo adapter can still provision migration storage over the same
 * `member_kv` collection. The adapter is deliberately narrow: runtime keys
 * remain opaque and list stays prefix-scoped at the storage boundary.
 *
 * @param {import("@porchlight/shared").StoreLike} store
 * @returns {import("@porchlight/agent-runtime").KeyValueBackend}
 */
export function createMemberKvBackend(store) {
  const records = store.collection("member_kv");
  return {
    async get(key) {
      const row = await records.findOne({ _id: key });
      return row?.value;
    },
    async set(key, value) {
      await records.updateOne({ _id: key }, { $set: { _id: key, value }, upsert: true });
      return value;
    },
    async delete(key) {
      await records.deleteOne({ _id: key });
      return true;
    },
    async list(prefix) {
      const rows = await records.find({});
      return rows
        .filter((row) => typeof row._id === "string" && row._id.startsWith(prefix))
        .map((row) => ({ key: row._id, value: row.value }));
    },
  };
}
