/**
 * Domain types for one swarm: members, posts, mentions and wait handles.
 *
 * Plain JSDoc so the bundle stays build-free: the Host loads these files as
 * ESM directly, with no transpile step.
 */

/**
 * One swarm, keyed by the coordinator's Session id.
 * @typedef {object} SwarmRecord
 * @property {string} swarmId Coordinator Session id; also the row key.
 * @property {string} title Human title, set by the coordinator.
 * @property {number} createdAt Epoch ms when created.
 * @property {number} seq Monotonic post sequence; the next post takes `seq + 1`.
 */

/**
 * One member of a swarm.
 * @typedef {object} MemberRecord
 * @property {string} name Stable member name inside the swarm, e.g. `parser`.
 * @property {string} [sessionId] Subagent Session id once activated.
 * @property {'coordinator'|'worker'|'verifier'} role Member role.
 * @property {'mentions'|'anything'} wakeMode `mentions` wakes only for `@name`/`@all`; `anything` wakes for every post.
 * @property {string} [provider] Provider the member runs on.
 * @property {string} [model] Model the member runs on.
 * @property {number} addedAt Epoch ms when the member was added.
 * @property {number} lastReadSeq Highest seq this member has read.
 * @property {number} lastNotifiedSeq Highest seq already delivered to this member's inbox.
 * @property {boolean} killed Set when the member was killed; kept for history.
 */

/**
 * One immutable post on the shared board.
 * @typedef {object} PostRecord
 * @property {number} seq Per-swarm monotonic sequence, starting at 1.
 * @property {string} author Author member name.
 * @property {string} text Post body.
 * @property {number} time Epoch ms.
 * @property {'post'|'brief'} kind `brief` marks a task assignment.
 * @property {string[]} mentions Member names named by `@name` in `text`.
 * @property {string} [requestId] Caller-minted idempotency key.
 */

/**
 * A wake-up waiter parked by `swarm_wait`.
 * @typedef {object} WaitHandleRecord
 * @property {string} member Member name that parked.
 * @property {number} since Seq the member had seen when it parked.
 * @property {number} parkedAt Epoch ms when parked.
 */

/**
 * Board page returned by `read_board`.
 * @typedef {object} BoardPage
 * @property {readonly PostRecord[]} posts Posts in ascending seq order.
 * @property {number} latestSeq Highest seq in the swarm after this read.
 * @property {boolean} truncated True when older posts were omitted.
 */

export {}
