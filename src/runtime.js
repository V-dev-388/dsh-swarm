/**
 * Swarm runtime: the one place that mutates the board and wakes members.
 *
 * Wake-up model (verified against the installed sources):
 * - `ctx.subagents.sendMessage` delivers to a running target at its next step and
 *   starts a turn on an idle one; it also cold-resumes a stopped member.
 * - `team_task_*` changes never wake anyone, so board notifications must go
 *   through `sendMessage` explicitly.
 * - `swarm_wait` parks on an in-process listener plus one timer. It never polls.
 */
import {
  hasDoneTag,
  hasStallTag,
  isValidMemberName,
  parseMentions,
  resolveMentions,
  shouldWake,
} from './mentions.js'

/**
 * The coordinator's name on the board. DSH fixes the subagent-tree root's
 * model-facing name to `lead` (see @deepseek-ai/dsh-subagent/src/names.ts), and
 * `mentions.js` reserves it so no member can take it.
 */
const ROOT_AGENT_NAME = 'lead'

/**
 * The key with the highest count, or `undefined` when the map is empty.
 *
 * Ties keep the earliest-inserted key rather than resolving arbitrarily: a
 * caller that reads the result twice on the same log must get the same answer,
 * and Map iteration order is insertion order.
 * @param {Map<string, number>} counts
 * @returns {string | undefined}
 */
function mostFrequent(counts) {
  let best
  let bestCount = 0
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key
      bestCount = count
    }
  }
  return best
}

/** Raised for caller mistakes the model can correct. */
export class SwarmError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SwarmError'
    this.code = code
  }
}

/** Coordinates one swarm. */
export class SwarmRuntime {
  /**
   * @param {object} deps
   * @param {import('./store.js').SwarmStore} deps.store
   * @param {any} deps.ctx Cordis context carrying `subagents` and `agents`.
   * @param {{ maxMembers: number, maxPostChars: number, waitTimeoutMs: number }} deps.config
   */
  constructor({ store, ctx, config }) {
    this.store = store
    this.ctx = ctx
    this.config = config
    /** @type {Map<string, Set<(seq: number) => void>>} */
    this.listeners = new Map()
    /**
     * In-flight inheritance per swarm. Not a cache of results: it exists so two
     * tool calls arriving in the same turn (a `status` and a `post`, say) join
     * one run instead of racing. The loser of the race would otherwise read an
     * empty board, decide it may import, and lose to `board-not-empty` — or, on
     * a slower host, import twice. Awaiting the stored promise makes the second
     * caller observe the same outcome as the first, which is the idempotency
     * the contract promises.
     * @type {Map<string, Promise<object>>}
     */
    this.inheriting = new Map()
  }

  /** The swarm id is always the coordinator's Session id. */
  swarmIdOf(agent) {
    return this.ctx.subagents.rootOf(agent).id
  }

  /** Subscribe to new posts on one swarm. Returns an unsubscribe function. */
  onPost(swarmId, listener) {
    let set = this.listeners.get(swarmId)
    if (!set) {
      set = new Set()
      this.listeners.set(swarmId, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.listeners.delete(swarmId)
    }
  }

  emitPost(swarmId, seq) {
    const set = this.listeners.get(swarmId)
    if (!set) return
    for (const listener of [...set]) {
      try {
        listener(seq)
      } catch {
        // A broken waiter must not stop the others.
      }
    }
  }

  async ensure(swarmId) {
    return this.store.ensureSwarm(swarmId)
  }

  async setTitle(swarmId, title) {
    await this.store.ensureSwarm(swarmId)
    return this.store.setTitle(swarmId, title)
  }

  /**
   * Pick the swarm the browser panel shows when the request names none.
   *
   * Not "the most recently created": a second session that merely ran
   * `swarm title` creates a swarm with a newer timestamp but almost no posts,
   * and picking it would make the panel show somebody else's empty board while
   * the session you are actually watching has dozens of posts. Activity is the
   * honest signal — the swarm being used has the most posts — so sort by
   * `seq` first and fall back to recency only to break ties.
   */
  async mostRecentSwarmId() {
    const swarms = await this.store.listSwarms()
    if (swarms.length === 0) return undefined
    const best = swarms.reduce((a, b) => {
      const bySeq = (b.seq ?? 0) - (a.seq ?? 0)
      if (bySeq !== 0) return bySeq > 0 ? b : a
      return (b.createdAt ?? 0) > (a.createdAt ?? 0) ? b : a
    })
    return best.swarmId
  }

  /**
   * Raw subagent-tree rows, for diagnosing why a hierarchy is missing.
   *
   * The panel can only draw depth it was given, so when a graph comes out flat
   * there are two very different causes: the host has no subagent service, or
   * the members genuinely have no children. This returns what the host said
   * verbatim, so the difference is observable instead of guessed.
   * @returns {Promise<{ available: boolean, count: number, rows: Array<object> }>}
   */
  async describeTree(swarmId) {
    if (!this.ctx.subagents || typeof this.ctx.subagents.listDescendants !== 'function') {
      return { available: false, count: 0, rows: [] }
    }
    let descendants
    try {
      descendants = await this.ctx.subagents.listDescendants(swarmId)
    } catch (error) {
      return {
        available: true,
        count: 0,
        rows: [{ error: error instanceof Error ? error.message : 'listDescendants failed' }],
      }
    }
    return {
      available: true,
      count: descendants.length,
      rows: descendants.map(entry => ({
        kind: entry.kind,
        ...(entry.id === undefined ? {} : { id: entry.id }),
        ...(entry.path === undefined ? {} : { path: entry.path }),
        ...(entry.depth === undefined ? {} : { depth: entry.depth }),
        ...(entry.parentId === undefined ? {} : { parentId: entry.parentId }),
        ...(entry.mode === undefined ? {} : { mode: entry.mode }),
        ...(entry.activity === undefined ? {} : { activity: entry.activity }),
        ...(entry.reason === undefined ? {} : { reason: entry.reason }),
      })),
    }
  }

  /** Whether this Session id has a swarm on disk. */
  async hasSwarm(swarmId) {
    if (!swarmId) return false
    return (await this.store.getSwarm(swarmId)) !== undefined
  }

  /** Swarms the panel can switch between, most active first. */
  async listSwarms() {
    const swarms = await this.store.listSwarms()
    return swarms
      .map(s => ({ swarmId: s.swarmId, title: s.title ?? '', seq: s.seq ?? 0, createdAt: s.createdAt ?? 0 }))
      .sort((a, b) => (b.seq - a.seq) || (b.createdAt - a.createdAt))
  }

  /** Live (non-killed) member names. */
  async liveMemberNames(swarmId) {
    const members = await this.store.listMembers(swarmId)
    return members.filter(member => !member.killed).map(member => member.name)
  }

  /**
   * Derive the four-state lifecycle the coordinator reasons about.
   *
   * `waiting` and `working` come from the live subagent tree; `stopped` means
   * the roster knows the member but no subagent is running under that name
   * (typically after a restart — a post naming it revives it). `killed` is
   * permanent. The distinction matters because only `waiting` is free capacity
   * you can hand work to, while `working` will not answer until it finishes.
   *
   * Never throws: a host without a subagent service degrades to `stopped`.
   * @returns {Promise<Map<string, 'waiting'|'working'|'stopped'|'killed'>>}
   */
  async memberStates(swarmId, members) {
    return (await this.memberTree(swarmId, members)).states
  }

  /**
   * The live subagent tree plus each roster member's state.
   *
   * The tree is the only place the parent/child shape exists: the board and the
   * roster record who *said* what, never who *created* whom. `listDescendants`
   * gives each child's `path` (`a`, `a/b`) and `parentId`, which is exactly the
   * structure a relationship graph needs, so it is returned rather than reduced
   * to a state map and thrown away.
   *
   * Never throws: a host without a subagent service degrades to every live
   * member being `stopped`, with an empty tree.
   * @returns {Promise<{ states: Map<string,string>, tree: Array<object> }>}
   */
  async memberTree(swarmId, members) {
    const states = new Map()
    for (const member of members) {
      states.set(member.name, member.killed ? 'killed' : 'stopped')
    }
    const empty = { states, tree: [] }
    if (!this.ctx.subagents || typeof this.ctx.subagents.listDescendants !== 'function') {
      return empty
    }
    let descendants
    try {
      descendants = await this.ctx.subagents.listDescendants(swarmId)
    } catch {
      return empty
    }

    const activityByPath = new Map()
    const tree = []
    for (const entry of descendants) {
      if (entry.kind !== 'child') continue
      if (entry.path === undefined) continue
      activityByPath.set(entry.path, entry.activity)
      const segments = entry.path.split('/')
      tree.push({
        path: entry.path,
        // The last segment is the member name; the rest is its creator chain.
        name: segments[segments.length - 1],
        parentPath: segments.length > 1 ? segments.slice(0, -1).join('/') : '',
        // DSH reports the tree depth directly. Falling back to the segment
        // count keeps older hosts working, but the reported value is
        // authoritative because a member can be created by an unnamed agent,
        // in which case the path has fewer segments than the real depth.
        depth: Number.isSafeInteger(entry.depth) ? entry.depth : segments.length,
        activity: entry.activity,
        mode: entry.mode,
        ...(entry.label === undefined ? {} : { label: entry.label }),
        hasChildren: entry.hasChildren === true,
        // A child of a child: it was created by another member, not by the
        // coordinator. That is the recursion the flat graph cannot show.
        nested: segments.length > 1,
      })
    }

    for (const member of members) {
      if (member.killed) continue
      const activity = activityByPath.get(member.name)
      if (activity === 'running') states.set(member.name, 'working')
      else if (activity === 'inactive') states.set(member.name, 'waiting')
      else states.set(member.name, 'stopped')
    }
    return { states, tree }
  }

  /** Roster plus swarm header, for `swarm status`. */
  async status(swarmId) {
    const swarm = await this.store.getSwarm(swarmId)
    const members = await this.store.listMembers(swarmId)
    const states = await this.memberStates(swarmId, members)
    return {
      swarmId,
      title: swarm?.title ?? '',
      seq: swarm?.seq ?? 0,
      createdAt: swarm?.createdAt ?? 0,
      // Lineage, present only for a swarm derived from a fork. Omitted rather
      // than set to undefined: the tool output must be lossless JSON.
      ...(swarm?.inheritedFrom === undefined ? {} : { inheritedFrom: swarm.inheritedFrom }),
      members: members.map(member => ({
        name: member.name,
        role: member.role,
        wakeMode: member.wakeMode,
        state: states.get(member.name) ?? 'stopped',
        // Optional fields are omitted rather than set to undefined: the tool
        // output must be lossless JSON.
        ...(member.model === undefined ? {} : { model: member.model }),
        ...(member.provider === undefined ? {} : { provider: member.provider }),
        // `== null` covers both undefined and null: a null session id must be
        // omitted too, because the schema declares a string and a null would
        // fail the tool-output check.
        ...(member.sessionId == null ? {} : { sessionId: member.sessionId }),
        killed: member.killed,
        lastReadSeq: member.lastReadSeq,
      })),
    }
  }

  /**
   * Read-only projection for the browser panel. Reading here never advances a
   * member cursor, so the panel cannot consume posts a member still has to see.
   */
  async snapshot(swarmId, { since = 0, limit = 200 } = {}) {
    const swarm = await this.store.getSwarm(swarmId)
    const page = await this.store.readPosts(swarmId, since, limit)
    const members = await this.store.listMembers(swarmId)
    const { states, tree } = await this.memberTree(swarmId, members)
    return {
      swarmId,
      title: swarm?.title ?? '',
      latestSeq: page.latestSeq,
      createdAt: swarm?.createdAt ?? 0,
      truncated: page.truncated,
      // Lineage, so the panel can label a forked board as derived instead of
      // presenting copied posts as this Session's own history. Omitted rather
      // than set to undefined: this object is lossless JSON.
      ...(swarm?.inheritedFrom === undefined ? {} : { inheritedFrom: swarm.inheritedFrom }),
      // Who created whom, straight from the live subagent tree. Empty when no
      // subagent service is available; the panel then falls back to the board.
      tree,
      posts: page.posts.map(post => ({
        seq: post.seq,
        author: post.author,
        text: post.text,
        time: post.time,
        kind: post.kind,
        mentions: post.mentions,
      })),
      members: members.map(member => ({
        name: member.name,
        role: member.role,
        wakeMode: member.wakeMode,
        state: states.get(member.name) ?? 'stopped',
        ...(member.model === undefined ? {} : { model: member.model }),
        killed: member.killed,
        lastReadSeq: member.lastReadSeq,
      })),
    }
  }

  /**
   * Add a member record, and optionally brief it in the same call.
   *
   * `brief` exists because naming a member is not the same as starting it: the
   * roster row alone leaves a worker that has been created but told nothing,
   * which then has to be woken by a second post. Passing `brief` posts
   * `@<name> <brief>` as the coordinator immediately, so the worker's first
   * waking message already carries its task. The post is honest about
   * delivery: a worker whose subagent has not been started yet still gets the
   * brief on the board (it reads it when it wakes), and `undelivered` reports
   * that no live session received it.
   *
   * @returns {Promise<{ member: object, post: object | null }>}
   */
  async addMember(swarmId, { name, role = 'worker', wakeMode = 'mentions', provider, model, brief }) {
    await this.store.ensureSwarm(swarmId)
    if (!isValidMemberName(name)) {
      throw new SwarmError(
        'INVALID_MEMBER_NAME',
        `invalid member name '${name}': must match /^[a-z][a-z0-9-]{0,31}$/ and must not be 'lead'`,
      )
    }
    const existing = await this.store.getMember(swarmId, name)
    if (existing) {
      throw new SwarmError('MEMBER_EXISTS', `member '${name}' already exists in this swarm`)
    }
    const live = await this.liveMemberNames(swarmId)
    if (live.length >= this.config.maxMembers) {
      throw new SwarmError(
        'TOO_MANY_MEMBERS',
        `swarm already has ${live.length} live members (limit ${this.config.maxMembers})`,
      )
    }
    const board = await this.store.readPosts(swarmId, 0, 1)
    const member = await this.store.putMember(swarmId, {
      name,
      role,
      wakeMode,
      provider,
      model,
      addedAt: Date.now(),
      lastReadSeq: 0,
      lastNotifiedSeq: board.latestSeq,
      killed: false,
    })
    if (typeof brief !== 'string' || brief.trim() === '') {
      return { member, post: null }
    }
    // The role's reasoning guidance rides with the brief, so the coordinator
    // does not have to remember to write it into every assignment. A caller
    // that already stated its own instruction keeps it: the guidance is a
    // default, not an override.
    const guidance = this.guidanceFor?.(role) ?? ''
    const text = guidance && !brief.includes(guidance)
      ? `@${name} ${brief.trim()}\n\n${guidance}`
      : `@${name} ${brief.trim()}`
    const post = await this.post(swarmId, { author: ROOT_AGENT_NAME, text, kind: 'brief' })
    return { member, post }
  }

  /**
   * Kill a member: stop its running turn, then mark it dead in the roster.
   *
   * Marking alone was a lie the panel told convincingly — a red dot reading
   * "killed" over a subagent that kept writing files. DSH separates the two
   * facts on purpose (`interrupt` stops one execution; the Activation and its
   * descendants survive so a later message can resume the member), so this
   * method does both and reports which parts actually happened.
   *
   * Interrupt first, mark second: if the store write fails after a successful
   * stop, the member is stopped and merely still shown as alive, which is the
   * safe direction. The reverse would leave a "killed" member running.
   *
   * @returns {Promise<{member: object, interrupt: 'sent'|'no-session'|'failed'|'unavailable'}>}
   */
  async killMember(swarmId, name) {
    const member = await this.store.getMember(swarmId, name)
    if (!member) throw new SwarmError('NO_MEMBER', `no member named '${name}'`)

    const interrupt = await this.interruptMember(swarmId, member)

    await this.store.clearWait(swarmId, name)
    const updated = await this.store.updateMember(swarmId, name, current => ({
      ...current,
      killed: true,
    }))
    return { member: updated, interrupt }
  }

  /**
   * Ask DSH to stop one member's current execution.
   *
   * Never throws: killing is a best-effort stop, and the roster write that
   * follows must still happen. The returned status is what the tool reports, so
   * "we could not reach it" never reads as "it is stopped".
   *
   * `interrupt` needs the target's durable Session id and an authority that
   * owns the live tree — the coordinator's own Agent. A member with no bound
   * session never started, so there is nothing to stop.
   *
   * @returns {Promise<'sent'|'no-session'|'failed'|'unavailable'>}
   */
  async interruptMember(swarmId, member) {
    const subagents = this.ctx.subagents
    if (!subagents || typeof subagents.interrupt !== 'function') return 'unavailable'
    if (member.sessionId == null) return 'no-session'
    const root = this.rootAgentFor(swarmId)
    if (!root) return 'failed'
    try {
      await subagents.interrupt(member.sessionId, root)
      return 'sent'
    } catch {
      // UNAUTHORIZED, an already-finished target, or a replaced parent: the
      // roster still gets marked, and the caller sees that the stop was not
      // confirmed.
      return 'failed'
    }
  }

  /**
   * Lazily bind roster members to their subagent sessions.
   *
   * `swarm add` only writes a roster row: naming a member does not create a
   * subagent, so the roster may carry no `sessionId` until DSH actually starts
   * one under that name. Here we reconcile: one `listDescendants` call lists
   * the coordinator's subagent tree, and every roster member still missing a
   * `sessionId` whose name matches a child's single-segment `path` gets that
   * child's session id written back into the roster.
   *
   * Idempotent: members that already have a `sessionId` are skipped, and a
   * failure of `listDescendants` is swallowed so the swarm degrades to the
   * pre-binding behavior instead of breaking posting. Only `continuable`
   * children bind: `sendMessage` cannot reach a one-shot subagent.
   *
   * @returns {Promise<string[]>} names bound in this pass
   */
  async bindSessionIds(swarmId) {
    const members = await this.store.listMembers(swarmId)
    // `== null` covers both `undefined` (never bound) and `null` (a binding
    // that did not stick): either way the member is retried on the next pass,
    // instead of being stuck undelivered forever.
    const missing = members.filter(member => !member.killed && member.sessionId == null)
    if (missing.length === 0) return []

    let descendants
    try {
      descendants = await this.ctx.subagents.listDescendants(swarmId)
    } catch {
      // Degraded mode: no binding, no failure. `post` still reports the gap.
      return []
    }

    const byPath = new Map()
    for (const entry of descendants) {
      // Only continuable children: `sendMessage` cannot reach a one-shot
      // subagent, so binding one would guarantee an undelivered report.
      if (entry.kind === 'child' && entry.mode === 'continuable') {
        byPath.set(entry.path, entry.id)
      }
    }

    const bound = []
    for (const member of missing) {
      const sessionId = byPath.get(member.name)
      if (sessionId === undefined) continue
      await this.store.updateMember(swarmId, member.name, current => ({
        ...current,
        sessionId,
      }))
      bound.push(member.name)
    }
    return bound
  }

  /**
   * Append one post and wake the members it names.
   * @returns {Promise<{ post: object, woken: string[], unresolved: string[], undelivered: string[], duplicate: boolean }>}
   */
  async post(swarmId, { author, text, kind = 'post', requestId }) {
    await this.store.ensureSwarm(swarmId)

    if (typeof text !== 'string' || text.trim() === '') {
      throw new SwarmError('EMPTY_POST', 'post text must not be empty')
    }
    if (text.length > this.config.maxPostChars) {
      throw new SwarmError(
        'POST_TOO_LONG',
        `post is ${text.length} chars; limit is ${this.config.maxPostChars}`,
      )
    }

    const existing = await this.store.findPostByRequestId(swarmId, requestId)
    if (existing) {
      return { post: existing, woken: [], unresolved: [], undelivered: [], duplicate: true }
    }

    // Reconcile roster rows with the live subagent tree before delivery: one
    // listDescendants plus a few idempotent roster writes. Failures inside are
    // swallowed, so a degraded host cannot break posting.
    await this.bindSessionIds(swarmId)

    const members = await this.store.listMembers(swarmId)
    const live = members.filter(member => !member.killed)
    const raw = parseMentions(text)
    const { resolved, unresolved } = resolveMentions(raw, live.map(member => member.name))
    const allNamed = raw.includes('all')

    const post = await this.store.appendPost(swarmId, {
      author,
      text,
      time: Date.now(),
      kind,
      mentions: resolved,
      requestId,
    })

    // Advance the author's own cursor so it does not re-read its own post.
    if (members.some(member => member.name === author)) {
      await this.store.updateMember(swarmId, author, current => ({
        ...current,
        lastReadSeq: Math.max(current.lastReadSeq, post.seq),
      }))
    }

    this.emitPost(swarmId, post.seq)

    // Waking is best-effort: a failed delivery must not fail the post. But it
    // must be reported: a member that was named yet could not be reached is
    // listed in `undelivered` so the model can act instead of assuming success.
    const woken = []
    const undelivered = []
    for (const member of live) {
      if (member.name === author) continue
      if (!shouldWake(member, post, allNamed)) continue
      const outcome = await this.notify(swarmId, member, post)
      if (outcome === 'sent') woken.push(member.name)
      else if (outcome === 'failed') undelivered.push(member.name)
    }

    return { post, woken, unresolved, undelivered, duplicate: false }
  }

  /**
   * Deliver one post into a member's inbox through the subagent tree.
   *
   * Three outcomes, and only one of them is silent:
   * - `sent`    the inbox accepted the message;
   * - `skipped` the member was already notified of this seq (dedupe) — the
   *   post genuinely reached it earlier, so there is nothing to report;
   * - `failed`  the post will not reach this member: no session is bound (no
   *   subagent runs under that name), there is no live root, or delivery threw.
   *   A named member nobody delivered to is exactly the silent failure this
   *   field exists to expose, so an unbound member counts as failed, not skipped.
   *
   * A failure to write the cursor back is NOT a delivery failure: the message
   * reached the inbox, and the only cost is one duplicate delivery later.
   * @returns {Promise<'sent' | 'skipped' | 'failed'>}
   */
  async notify(swarmId, member, post) {
    if (member.lastNotifiedSeq >= post.seq) return 'skipped'
    if (!member.sessionId) return 'failed'
    const root = this.rootAgentFor(swarmId)
    if (!root) return 'failed'

    const tag = hasDoneTag(post.text) ? ' [done]' : hasStallTag(post.text) ? ' [stall]' : ''
    const body = `@${member.name} board post #${post.seq} from ${post.author}${tag}\n\n${post.text}`

    try {
      await this.ctx.subagents.sendMessage(
        root,
        member.sessionId,
        [{ type: 'text', text: body }],
        { signal: AbortSignal.timeout(15_000) },
      )
    } catch {
      return 'failed'
    }
    // Delivery already succeeded; a cursor write failure must not turn it into
    // a reported failure. Worst case the member sees this post twice.
    try {
      await this.store.updateMember(swarmId, member.name, current => ({
        ...current,
        lastNotifiedSeq: Math.max(current.lastNotifiedSeq, post.seq),
      }))
    } catch {
      // Deliberately ignored: the message was delivered.
    }
    return 'sent'
  }

  /** The live Agent that owns this swarm's subagent tree. */
  rootAgentFor(swarmId) {
    // Best-effort: a missing `agents` service (tests, degraded hosts) means
    // delivery fails and is reported through `undelivered`, not a crash.
    if (!this.ctx.agents || typeof this.ctx.agents.list !== 'function') return undefined
    for (const agent of this.ctx.agents.list()) {
      if (agent.id === swarmId) return agent
    }
    return undefined
  }

  /**
   * Inherit the parent swarm's board when this Session is a fork.
   *
   * DSH's "branch session" (fork) mints a new Session id, and the swarm id *is*
   * the root Session id — so a fork silently becomes a brand-new empty swarm:
   * the panel goes blank, the history is gone, and posts land on a board nobody
   * is reading. The decided semantics are "derived swarm": at fork time the
   * parent's posts up to the cut are copied in, the roster is not.
   *
   * The hard part is finding the parent, because DSH's fork does **not** write
   * a `parentSession` field into the new log (verified against real data). What
   * it does leave is the inherited event prefix: `snapshotEvents()` up to
   * `inheritedEventCount` is the parent's own log verbatim. So the parent is
   * recoverable from evidence inside that prefix, in two passes:
   *
   *   1. `job/*` events carry `data.owner`, the Session that registered the
   *      background job. In real data 152 such events all name one Session.
   *   2. Failing that, any tool result whose JSON mentions
   *      `swarmId: session-…` — the swarm tools themselves echo the id.
   *
   * Both passes take the **most frequent** candidate rather than the first: a
   * fork can inherit a prefix that also mentions an unrelated Session (a brief
   * quoting another swarm's id, a job owned by a subagent), and a single stray
   * hit must not decide lineage. Frequency is what makes the answer stable.
   *
   * Idempotent and never throws. It is a side effect that runs on tool entry, so
   * a failure here must degrade to "no inheritance", never to a broken tool.
   * @returns {Promise<{ inherited: boolean, from?: string, posts?: number, atSeq?: number, reason?: string }>}
   */
  async inheritFromFork(swarmId) {
    // Concurrent callers join the first run instead of repeating the scan. The
    // map is cleaned in `finally` so a finished swarm is re-judged by the meta
    // gate on the next call rather than by a stale in-memory promise: that
    // keeps the *stored* record the single source of truth for idempotency.
    const running = this.inheriting.get(swarmId)
    if (running) return running
    const run = this.inheritFromForkOnce(swarmId)
    this.inheriting.set(swarmId, run)
    try {
      return await run
    } finally {
      this.inheriting.delete(swarmId)
    }
  }

  /**
   * The body of one inheritance run. Split from `inheritFromFork` so the
   * de-duplication map wraps a plain promise instead of the public method
   * (which would otherwise await itself).
   *
   * The ordering of the early returns is deliberate and load-bearing:
   * the meta gate comes first so an already-inherited swarm costs one file read
   * and no log scan; `isSeeded` next, because a root Session is not a fork and
   * the prefix scan would be meaningless; the cut last, because a fork with an
   * empty prefix has no cut to copy to.
   * @returns {Promise<{ inherited: boolean, from?: string, posts?: number, atSeq?: number, reason?: string }>}
   */
  async inheritFromForkOnce(swarmId) {
    try {
      // 1. Idempotency gate. A stored `inheritedFrom` is the whole answer: this
      //    swarm has been judged before, so re-scanning the log could only
      //    produce the same verdict at the cost of a full prefix walk.
      const meta = await this.store.getSwarm(swarmId)
      if (meta?.inheritedFrom) {
        return { inherited: false, reason: 'already-inherited' }
      }

      const agent = this.rootAgentFor(swarmId)
      const session = agent?.session
      if (!session || typeof session.snapshotEvents !== 'function') {
        // No live Session to read. A stopped swarm still has its board, so this
        // is "cannot tell", not "not a fork" — but it is reported the same way
        // because the caller can only act on "no inheritance happened".
        return { inherited: false, reason: 'no-parent-swarm' }
      }

      // 2. Only forks inherit. `isSeeded` is exactly the fork marker: DSH sets
      //    it on the header of a Session constructed from another's log.
      if (session.header?.isSeeded !== true) {
        return { inherited: false, reason: 'not-a-fork' }
      }

      // 3. The inherited prefix is the parent's log, and `inheritedEventCount`
      //    is its exact length. Everything past it belongs to this Session.
      const cut = session.inheritedEventCount
      if (!Number.isSafeInteger(cut) || cut <= 0) {
        return { inherited: false, reason: 'no-fork-cut' }
      }
      const prefix = session.snapshotEvents().slice(0, cut)
      if (prefix.length === 0) {
        return { inherited: false, reason: 'no-fork-cut' }
      }

      // 4. Locate the parent swarm from evidence inside the prefix.
      const parentSwarmId = this.parentSwarmFromPrefix(prefix)
      if (!parentSwarmId) {
        return { inherited: false, reason: 'no-parent-swarm' }
      }

      // 5. A candidate is only a parent if that swarm actually exists here. The
      //    prefix can name a Session from another machine or a since-deleted
      //    swarm; importing from a board we cannot read would report a false
      //    inheritance with zero posts.
      const parent = await this.store.getSwarm(parentSwarmId)
      if (!parent) {
        return { inherited: false, reason: 'no-parent-swarm' }
      }

      // 6. The cut. `atSeq` is the parent-side seq of the last inherited event:
      //    the prefix is 0-indexed and `cut` is its length, so the last index is
      //    `cut - 1`. `atTime` is that event's clock, which is the honest
      //    boundary for "what the parent had already said by fork time".
      const atSeq = cut - 1
      const atTime = prefix[prefix.length - 1]?.time
      if (!Number.isFinite(atTime)) {
        return { inherited: false, reason: 'no-fork-cut' }
      }

      // 7. Only posts the parent had already made. A post whose `time` is after
      //    the cut was written by the parent *after* the fork; copying it would
      //    rewrite history the forked session never saw. Sorted by seq because
      //    `importPosts` preserves seqs and a board must read in order.
      const board = await this.store.readBoard(parentSwarmId)
      const kept = board
        .filter(post => Number.isFinite(post?.time) && post.time <= atTime)
        .sort((a, b) => a.seq - b.seq)

      // 8. Import. `board-not-empty` means this swarm already posted on its own
      //    before the first tool call ran: those posts are the user's real work,
      //    so overwriting them is never acceptable. We still record the lineage
      //    below — the fact of the fork is true even when the copy was refused.
      //
      //    `posts` in the record is `result.copied`, NOT `kept.length`: it must
      //    mean "how many posts actually landed here". In this branch they are
      //    wildly different (33 candidates, 0 copied), and reporting the
      //    candidate count would have the panel claim a copy that never
      //    happened. Reading the number from the one call that performed the
      //    write keeps the record honest by construction.
      //
      //    `reason` is what makes `posts: 0` unambiguous, because two very
      //    different histories collapse into that number: a parent board that
      //    was genuinely empty before the cut, and a copy refused because this
      //    swarm already had work of its own. Without it the panel can only
      //    guess, and "the parent board had no posts yet" would be a lie about
      //    a 33-post parent. `imported` covers both the normal copy and the
      //    empty-parent case, since the copy was in fact made (of nothing).
      const result = await this.store.importPosts(swarmId, kept)
      // A store that reports no integer `copied` cannot be trusted to have
      // copied anything, so the record claims 0. Understating is the only safe
      // direction here: overstating is exactly the defect this replaced, and an
      // `undefined` would fail the tool's lossless-JSON output check.
      const copied = Number.isInteger(result?.copied) ? result.copied : 0
      if (result?.reason === 'board-not-empty') {
        await this.store.setInheritedFrom(swarmId, {
          swarmId: parentSwarmId,
          atSeq,
          atTime,
          posts: copied,
          reason: result.reason,
        })
        return { inherited: false, reason: 'board-not-empty' }
      }

      // 9. Record the lineage for both the panel and the idempotency gate above.
      await this.store.setInheritedFrom(swarmId, {
        swarmId: parentSwarmId,
        atSeq,
        atTime,
        posts: copied,
        reason: result?.reason ?? 'imported',
      })

      return { inherited: true, from: parentSwarmId, posts: copied, atSeq }
    } catch (error) {
      // Side-effect step: a broken Session log, an unwritable board or a host
      // without `agents` must not take the swarm tools down with it.
      return {
        inherited: false,
        reason: 'error: ' + (error instanceof Error ? error.message : String(error)),
      }
    }
  }

  /**
   * Find the parent swarm id inside a fork's inherited event prefix.
   *
   * Two independent signals, strongest first, each resolved by frequency:
   * - `job/registered` / `job/settled` carry `data.owner`. This is the strongest
   *   signal because DSH writes it itself on every background job, so a session
   *   that ran any job leaves a dense trail of its own id.
   * - a `tool/result` whose payload mentions `swarmId: session-…`. Weaker: it
   *   appears only when the swarm tools ran, and the text can quote *another*
   *   swarm (a brief pasted between sessions), which is precisely why the
   *   winner is the most frequent rather than the first match.
   *
   * The format check is not cosmetic: it keeps a malformed or truncated id from
   * reaching `getSwarm`, where it would silently resolve to "no parent".
   * @returns {string | undefined}
   */
  parentSwarmFromPrefix(prefix) {
    // One pattern, shared by both passes, so a candidate accepted by the scan is
    // a candidate the validator accepts.
    const SESSION_ID = /^session-[0-9a-f-]{36}$/

    const ownerCounts = new Map()
    for (const event of prefix) {
      if (event?.type !== 'job/registered' && event?.type !== 'job/settled') continue
      const owner = event.data?.owner
      if (typeof owner !== 'string' || !SESSION_ID.test(owner)) continue
      ownerCounts.set(owner, (ownerCounts.get(owner) ?? 0) + 1)
    }
    const byOwner = mostFrequent(ownerCounts)
    if (byOwner) return byOwner

    // Fallback: the id quoted in a tool result. `JSON.stringify` is used because
    // the mention can sit at any depth of the payload; the regex tolerates the
    // JSON quoting and spacing between the key and the value.
    const QUOTED = /swarmId["\\: ]+?(session-[0-9a-f-]{36})/g
    const quotedCounts = new Map()
    for (const event of prefix) {
      if (event?.type !== 'tool/result') continue
      let json
      try {
        json = JSON.stringify(event.data)
      } catch {
        // A cyclic or unserializable payload simply carries no evidence.
        continue
      }
      if (typeof json !== 'string') continue
      for (const match of json.matchAll(QUOTED)) {
        const id = match[1]
        if (!SESSION_ID.test(id)) continue
        quotedCounts.set(id, (quotedCounts.get(id) ?? 0) + 1)
      }
    }
    return mostFrequent(quotedCounts)
  }

  /** Read a board page and advance the reader's cursor. */
  async read(swarmId, reader, since, limit = 50) {
    const page = await this.store.readPosts(swarmId, since, limit)
    const member = await this.store.getMember(swarmId, reader)
    if (member) {
      const highest = page.posts.length > 0 ? page.posts[page.posts.length - 1].seq : since
      await this.store.updateMember(swarmId, reader, current => ({
        ...current,
        lastReadSeq: Math.max(current.lastReadSeq, highest),
      }))
    }
    return {
      latestSeq: page.latestSeq,
      truncated: page.truncated,
      // Optional fields are omitted rather than set to undefined: the tool output
      // must be lossless JSON and match the declared schema.
      posts: page.posts.map(post => ({
        seq: post.seq,
        author: post.author,
        text: post.text,
        time: post.time,
        kind: post.kind,
        mentions: post.mentions,
        ...(post.requestId === undefined ? {} : { requestId: post.requestId }),
      })),
    }
  }

  /**
   * Park until a post newer than `since` arrives, or the timeout expires.
   *
   * Registers a wait handle and resolves from the post listener, with one timer
   * for the deadline. It never polls the board. The handle is removed before the
   * promise settles, so a caller that observes the result never sees a stale
   * waiter on disk.
   *
   * @returns {Promise<{ reason: 'post' | 'timeout' | 'aborted', seq: number }>}
   */
  async wait(swarmId, member, since, timeoutMs, signal) {
    const board = await this.store.readPosts(swarmId, 0, 1)
    if (board.latestSeq > since) {
      return { reason: 'post', seq: board.latestSeq }
    }

    await this.store.putWait(swarmId, { member, since, parkedAt: Date.now() })

    return new Promise(resolve => {
      let settled = false
      const finish = (reason, seq) => {
        if (settled) return
        settled = true
        unsubscribe()
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        // Remove the handle first, then settle, so the observable state matches.
        this.store.clearWait(swarmId, member)
          .catch(() => {})
          .finally(() => resolve({ reason, seq }))
      }

      const unsubscribe = this.onPost(swarmId, seq => {
        if (seq > since) finish('post', seq)
      })

      const timer = setTimeout(
        () => finish('timeout', since),
        timeoutMs,
      )

      const onAbort = () => finish('aborted', since)
      if (signal) {
        if (signal.aborted) {
          finish('aborted', since)
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }
}
