/**
 * Swarm persistence: one append-only JSONL board per swarm, plus a roster file.
 *
 * Why not `storageDomain`: a bundle installed by directory link is loaded from
 * its own path, and the profile that hosts it cannot resolve `zod` or
 * `@deepseek-ai/dsh-storage-domain` from disk — those ship inside the app
 * archive. So this store uses only Node built-ins, which every host has.
 *
 * Durability model:
 * - The board is append-only. `seq` is assigned under a per-swarm promise chain,
 *   so concurrent posts never share a number.
 * - Each post is one JSON line, appended with `fs.appendFile` and flushed before
 *   the call resolves. A torn final line is dropped on read, so a crash costs at
 *   most the in-flight post.
 * - `seq` comes from a persisted high-water counter (`counter.json`), never
 *   derived from the board tail — a torn tail line must not cause seq reuse.
 *   Reservation (read max(counter, board) → write counter with fsync + atomic
 *   rename) happens under a cross-instance lock file, then the board line is
 *   appended, so on disk counter >= board max seq always: a failed counter
 *   write fails the post with the board untouched, and a crash between the
 *   two writes leaves a harmless reserved-seq gap. Losing a board line to a
 *   power cut is acceptable; reusing a seq is not.
 * - The roster and meta are written through `writeJson`, which renames a temp
 *   file into place but does NOT fsync: losing them to a power cut costs at
 *   most one low-value rewrite. That is the accepted trade-off for those files;
 *   only the counter gets the fsync treatment, because it guards seq uniqueness.
 */
import { appendFile, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'

/** Root directory for this plugin's data. */
const DEFAULT_ROOT = () => {
  const home = process.env.DSH_HOME || join(process.env.HOME || '.', '.dsh')
  return join(home, 'storages', 'dsh-swarm')
}

/** One swarm's on-disk layout. */
function swarmPaths(root, swarmId) {
  const dir = join(root, 'swarms', encodeURIComponent(swarmId))
  return {
    dir,
    board: join(dir, 'board.jsonl'),
    counter: join(dir, 'counter.json'),
    roster: join(dir, 'roster.json'),
    meta: join(dir, 'meta.json'),
  }
}

/** Read a JSON file, returning `fallback` when it is absent or unreadable. */
async function readJson(path, fallback) {
  try {
    const text = await readFile(path, 'utf8')
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

/**
 * Temp-file name for an atomic write. Unique per attempt (not per process):
 * two SwarmStore instances in one process share `process.pid`, so a pid-only
 * suffix would make concurrent writes collide on the same temp file.
 */
function tempName(path) {
  return `${path}.${process.pid}.${randomUUID()}.tmp`
}

/** Write a JSON file atomically through a temp sibling and a rename. */
async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temp = tempName(path)
  try {
    await writeFile(temp, JSON.stringify(value, null, 2), 'utf8')
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Write the high-water counter: fsync the temp file, then atomically rename it
 * into place, so after a crash the counter on disk is either the old or the new
 * value — never partial. A failure here must propagate and fail the post.
 */
async function writeCounterFile(path, seq) {
  await mkdir(dirname(path), { recursive: true })
  const temp = tempName(path)
  const handle = await open(temp, 'w')
  try {
    await handle.writeFile(JSON.stringify({ seq }), 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
  await handle.close()
  await rename(temp, path)
}

/**
 * Read the high-water seq from the counter file, reconciled against the
 * board's max seq. The counter file is authoritative when present and holds an
 * integer (a float or other junk is corrupt and ignored, because a non-integer
 * seq would violate the tool schema downstream). The board max is a lower
 * bound, so a counter that lags the board — a crash in some historical write
 * order, or a hand-repaired file — heals instead of reusing an on-disk seq.
 * This runs under the reservation lock, so every writer sees the same truth.
 * The per-instance cache only skips the board scan (the O(n) part); the tiny
 * counter.json read is never skipped. It is refreshed under the same lock, so
 * it can never be ahead of what any writer committed.
 */
async function readHighWater(paths, cache, swarmId) {
  let seq = 0
  const existing = await readJson(paths.counter, undefined)
  if (existing && Number.isInteger(existing.seq)) seq = existing.seq
  const cached = cache.get(swarmId)
  if (Number.isInteger(cached) && cached >= seq) {
    return cached
  }
  try {
    const text = await readFile(paths.board, 'utf8')
    for (const row of parseBoard(text)) {
      if (Number.isInteger(row.seq) && row.seq > seq) seq = row.seq
    }
  } catch {
    // No board file yet: a fresh swarm starting from 0.
  }
  cache.set(swarmId, seq)
  return seq
}

/**
 * Run `critical` while holding the swarm's exclusive lock file, so two
 * SwarmStore instances in the same process (or two processes) cannot
 * interleave their work: the per-instance `serial()` chain only serializes one
 * instance. The lock is taken with O_EXCL (`'wx'`) creation; a lock older than
 * LOCK_STALE_MS is considered abandoned (its holder crashed) and is broken.
 * The wait deadline is strictly greater than LOCK_STALE_MS (see
 * LOCK_WAIT_MS), so a waiter always outlives the staleness horizon: a crashed
 * holder's lock is guaranteed breakable before the waiter gives up.
 */
const LOCK_STALE_MS = 10_000
const LOCK_WAIT_MS = LOCK_STALE_MS + 2_000

/**
 * Lock timing constants, exported for tests: the invariant
 * `LOCK_WAIT_MS > LOCK_STALE_MS` must hold, or a waiter could time out while
 * the holder's lock still looks fresh — every post failing for a window
 * after a crash.
 */
export const LOCK_TIMING = { staleMs: LOCK_STALE_MS, waitMs: LOCK_WAIT_MS }

async function withLock(paths, critical) {
  const lockPath = `${paths.counter}.lock`
  await mkdir(paths.dir, { recursive: true })
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    const lock = await tryTakeLock(lockPath)
    if (lock) {
      try {
        return await critical()
      } finally {
        await rm(lockPath, { force: true }).catch(() => {})
      }
    }
    if (Date.now() > deadline) throw new Error('swarm lock timeout')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/** O_EXCL lock attempt; breaks the lock when it is stale. */
async function tryTakeLock(lockPath) {
  try {
    const handle = await open(lockPath, 'wx')
    await handle.writeFile(String(Date.now()), 'utf8')
    await handle.close()
    return true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const stats = await stat(lockPath).catch(() => null)
    if (stats && Date.now() - stats.mtimeMs < LOCK_STALE_MS) return false
    await rm(lockPath, { force: true }).catch(() => {})
    // Retry the exclusive create immediately on the next loop pass.
    return false
  }
}

/**
 * Repair a torn board tail before appending: a crash mid-append can leave a
 * final line without its `\n`. Appending after such a fragment would splice
 * the new post onto the fragment — one long corrupt line that parseBoard
 * drops, silently losing the new post and reusing its seq. If the file is
 * non-empty and does not end with `\n`, append one newline first. Must run
 * under the same lock as the append that follows.
 */
async function repairBoardTail(board) {
  const stats = await stat(board).catch(() => null)
  if (!stats || stats.size === 0) return
  const handle = await open(board, 'r')
  try {
    const buffer = Buffer.alloc(1)
    const { bytesRead } = await handle.read({ buffer, position: stats.size - 1 })
    if (bytesRead === 1 && buffer[0] !== 0x0a) {
      await appendFile(board, '\n', 'utf8')
    }
  } finally {
    await handle.close()
  }
}

/**
 * Parse a board file, dropping a torn trailing line.
 * @returns {Array<object>}
 */
function parseBoard(text) {
  const out = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      out.push(JSON.parse(trimmed))
    } catch {
      // A torn write from a crash; the rest of the file is still valid.
    }
  }
  return out
}

/** Reads and writes one swarm's records. */
export class SwarmStore {
  /** @param {string} [root] Overrides the data root; used by tests. */
  constructor(root = DEFAULT_ROOT()) {
    this.root = root
    /** @type {Map<string, Promise<unknown>>} per-swarm write chain */
    this.chains = new Map()
    /** @type {Map<string, object[]>} parsed board cache */
    this.boardCache = new Map()
    /**
     * In-memory counter cache, keyed by swarmId. Reserve-and-append is the
     * only mutating path, so after the first load this cache tracks the
     * high-water mark without rescanning the board file (the cross-instance
     * lock re-reads counter.json each reservation; the cache only skips the
     * board scan, never the authoritative counter).
     * @type {Map<string, number>}
     */
    this.counterCache = new Map()
  }

  /** Serialize writes per swarm so seq assignment cannot interleave. */
  serial(swarmId, operation) {
    const previous = this.chains.get(swarmId) ?? Promise.resolve()
    const next = previous.then(operation, operation)
    // Keep the chain alive but never reject it, so one failure cannot poison it.
    this.chains.set(swarmId, next.catch(() => {}))
    return next
  }

  paths(swarmId) {
    return swarmPaths(this.root, swarmId)
  }

  /** @returns {Promise<object | undefined>} */
  async getSwarm(swarmId) {
    const meta = await readJson(this.paths(swarmId).meta, undefined)
    if (!meta) return undefined
    const board = await this.readBoard(swarmId)
    return { ...meta, seq: board.length > 0 ? board[board.length - 1].seq : 0 }
  }

  /** Create the swarm when absent; returns the record. */
  async ensureSwarm(swarmId, title = '') {
    const existing = await readJson(this.paths(swarmId).meta, undefined)
    if (existing) return { ...existing, seq: (await this.readBoard(swarmId)).at(-1)?.seq ?? 0 }
    const record = { swarmId, title, createdAt: Date.now() }
    await writeJson(this.paths(swarmId).meta, record)
    return { ...record, seq: 0 }
  }

  async setTitle(swarmId, title) {
    const meta = await readJson(this.paths(swarmId).meta, { swarmId, title: '', createdAt: Date.now() })
    await writeJson(this.paths(swarmId).meta, { ...meta, title })
    return this.getSwarm(swarmId)
  }

  /**
   * Record that this swarm was forked from another one. The record is stored
   * verbatim under `meta.inheritedFrom` and rides out through `getSwarm`'s
   * `{ ...meta }` spread, so callers can show lineage without a second read.
   *
   * The store deliberately does not interpret the record: it neither fills in
   * nor strips fields, so the shape below is a caller-side contract, not an
   * enforced one. That matters for `posts` and `reason`, which exist as a pair:
   * `posts` is the number of posts ACTUALLY copied (0 when the copy was
   * refused), and `reason` disambiguates the two states that both report 0 —
   * a parent board that was genuinely empty (`imported`) and a copy refused
   * because this swarm had already posted on its own (`board-not-empty`).
   * `reason` is optional because records written before it existed are still
   * read by the panel and the tool schema.
   * @param {{swarmId: string, atSeq: number, atTime: number, posts: number, reason?: 'imported' | 'board-not-empty'}} record
   * @returns {Promise<object>} the written meta record
   */
  async setInheritedFrom(swarmId, record) {
    const meta = await readJson(this.paths(swarmId).meta, { swarmId, title: '', createdAt: Date.now() })
    const next = { ...meta, inheritedFrom: record }
    await writeJson(this.paths(swarmId).meta, next)
    return next
  }

  /** Every swarm this machine knows about, newest first. */
  async listSwarms() {
    const dir = join(this.root, 'swarms')
    if (!existsSync(dir)) return []
    const { readdir } = await import('node:fs/promises')
    const entries = await readdir(dir, { withFileTypes: true })
    const out = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const swarmId = decodeURIComponent(entry.name)
      const record = await this.getSwarm(swarmId)
      if (record) out.push(record)
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  /**
   * Read the board, using a cache keyed by file mtime-independent line count.
   * @returns {Promise<object[]>}
   */
  async readBoard(swarmId) {
    const path = this.paths(swarmId).board
    try {
      const text = await readFile(path, 'utf8')
      const rows = parseBoard(text)
      this.boardCache.set(swarmId, rows)
      return rows
    } catch {
      return this.boardCache.get(swarmId) ?? []
    }
  }

  /** @returns {Promise<object | undefined>} */
  async getPost(swarmId, seq) {
    const rows = await this.readBoard(swarmId)
    return rows.find(row => row.seq === seq)
  }

  /** Idempotency lookup by request id. */
  async findPostByRequestId(swarmId, requestId) {
    if (!requestId) return undefined
    const rows = await this.readBoard(swarmId)
    return rows.find(row => row.requestId === requestId)
  }

  /**
   * Append one post. The whole mutation — seq reservation, counter commit,
   * torn-tail repair, and the board append — runs as ONE critical section,
   * held under the swarm's cross-instance lock file (the per-instance
   * `serial()` chain serializes this instance; the lock file serializes every
   * instance). Reservation commits the counter (fsync + atomic rename) BEFORE
   * the board line, so on disk counter >= board max seq always; the append is
   * inside the same section, so board lines land in seq order. The in-memory
   * counter cache keeps the normal path off the board rescan.
   * @returns {Promise<object>} the stored post
   */
  async appendPost(swarmId, post) {
    const paths = this.paths(swarmId)
    return this.serial(swarmId, () =>
      withLock(paths, async () => {
        // Reserve the seq and commit the counter FIRST (fsync + atomic
        // rename): if that write fails, the board is untouched and the post
        // fails cleanly. A crash between the two writes leaves a harmless
        // gap (a reserved seq with no post) — counter >= board max seq on
        // disk always, so a seq is never reused.
        const seq = (await readHighWater(paths, this.counterCache, swarmId)) + 1
        await writeCounterFile(paths.counter, seq)
        this.counterCache.set(swarmId, seq)
        const stored = { ...post, seq }
        // Repair a torn (newline-less) tail BEFORE appending, or the new
        // line would splice onto the fragment and be lost on parse.
        await repairBoardTail(paths.board)
        await appendFile(paths.board, JSON.stringify(stored) + '\n', 'utf8')
        this.boardCache.delete(swarmId)
        return stored
      }),
    )
  }

  /**
   * Copy a batch of posts into an EMPTY board, preserving each post's seq.
   *
   * Used when a Session forks: the child swarm inherits the parent's board up
   * to the fork point instead of starting blank. Seq values are carried over
   * verbatim (never renumbered), so inherited posts keep the numbers the parent
   * board and any quoted "@#12" reference already use.
   *
   * Runs as ONE critical section under the same cross-instance lock as
   * `appendPost`, plus this instance's `serial()` chain. Ordering inside it
   * mirrors `appendPost`'s invariant — counter BEFORE board — so a crash
   * leaves counter >= board max seq and the next append never reuses a seq.
   * An empty board is a precondition, not a best effort: once any post exists
   * this returns `{copied: 0, reason: 'board-not-empty'}` and writes no posts,
   * so a re-run can never duplicate or interleave into a live board.
   *
   * `meta.json` is established FIRST, before the board write, and only when
   * absent. This is load-bearing rather than tidiness: `getSwarm()` and
   * `listSwarms()` both key off the meta file, so a board without one is a
   * swarm that exists on disk and is invisible to every reader — the exact
   * "panel is blank but the history is there" failure this method exists to
   * fix. Creating it first means every crash window leaves a READABLE swarm:
   * dying before the board append yields a visible, empty swarm that the next
   * import fills in truthfully; dying after it yields a visible swarm with its
   * posts. The reverse order (meta last) leaves a swarm holding a full board
   * that nothing can see, and the `board-not-empty` refusal returns before it
   * could ever be repaired.
   *
   * Accepted trade-off, per review: in the narrow window where the board was
   * copied but the lineage was not yet recorded, the retry sees a non-empty
   * board, is refused, and records `{posts: 0, reason: 'board-not-empty'}`.
   * That understates the copy, and an understatement is the safe direction —
   * claiming a copy that never happened is the defect this path replaced.
   *
   * @param {Array<{seq: number}>} posts
   * @returns {Promise<{copied: number, reason?: 'board-not-empty'}>}
   */
  async importPosts(swarmId, posts) {
    if (!Array.isArray(posts) || posts.length === 0) return { copied: 0 }
    const paths = this.paths(swarmId)
    return this.serial(swarmId, () =>
      withLock(paths, async () => {
        // Make the swarm readable before anything is written to the board, and
        // never overwrite an existing record: `title` and `inheritedFrom` are
        // written by other methods and must survive this one.
        if (!(await readJson(paths.meta, undefined))) {
          await writeJson(paths.meta, { swarmId, title: '', createdAt: Date.now() })
        }
        // The emptiness check must happen INSIDE the lock: a concurrent
        // appendPost between the check and the write would otherwise be
        // duplicated or interleaved.
        if ((await this.readBoard(swarmId)).length > 0) {
          return { copied: 0, reason: 'board-not-empty' }
        }
        const maxSeq = posts.reduce(
          (max, row) => (Number.isInteger(row?.seq) && row.seq > max ? row.seq : max), 0)
        // Commit the counter FIRST, exactly as appendPost does: the next
        // appendPost must reserve maxSeq + 1 even if the board write dies.
        await writeCounterFile(paths.counter, maxSeq)
        this.counterCache.set(swarmId, maxSeq)
        // A torn tail cannot exist on a board we just proved empty, but the
        // repair keeps this path identical to appendPost's write sequence.
        await repairBoardTail(paths.board)
        await appendFile(paths.board, posts.map(row => JSON.stringify(row) + '\n').join(''), 'utf8')
        this.boardCache.delete(swarmId)
        return { copied: posts.length }
      }),
    )
  }

  /** Read posts with `seq > since`, ascending, capped at `limit`. */
  async readPosts(swarmId, since = 0, limit = 50) {
    const rows = await this.readBoard(swarmId)
    const latestSeq = rows.at(-1)?.seq ?? 0
    const filtered = rows.filter(row => row.seq > since)
    const truncated = filtered.length > limit
    return {
      posts: truncated ? filtered.slice(0, limit) : filtered,
      latestSeq,
      truncated,
    }
  }

  // ── roster ──────────────────────────────────────────────────────────────

  /** @returns {Promise<object[]>} */
  async listMembers(swarmId) {
    const roster = await readJson(this.paths(swarmId).roster, { members: [] })
    return Array.isArray(roster.members) ? roster.members : []
  }

  /** @returns {Promise<object | undefined>} */
  async getMember(swarmId, name) {
    const members = await this.listMembers(swarmId)
    return members.find(member => member.name === name)
  }

  /** Replace one member row, or append it when absent. */
  async putMember(swarmId, member) {
    return this.serial(swarmId, async () => {
      const members = await this.listMembers(swarmId)
      const index = members.findIndex(current => current.name === member.name)
      if (index >= 0) members[index] = member
      else members.push(member)
      await writeJson(this.paths(swarmId).roster, { members })
      return member
    })
  }

  /** Apply a change to one member row. */
  async updateMember(swarmId, name, change) {
    return this.serial(swarmId, async () => {
      const members = await this.listMembers(swarmId)
      const index = members.findIndex(member => member.name === name)
      if (index < 0) throw new Error(`no member named '${name}'`)
      members[index] = change(members[index])
      await writeJson(this.paths(swarmId).roster, { members })
      return members[index]
    })
  }

  // ── wait handles ────────────────────────────────────────────────────────

  /** Park one waiter. One handle per member; parking again replaces it. */
  async putWait(swarmId, wait) {
    return this.serial(swarmId, async () => {
      const roster = await readJson(this.paths(swarmId).roster, { members: [], waits: [] })
      const waits = Array.isArray(roster.waits) ? roster.waits : []
      const index = waits.findIndex(current => current.member === wait.member)
      if (index >= 0) waits[index] = wait
      else waits.push(wait)
      await writeJson(this.paths(swarmId).roster, { ...roster, waits })
      return wait
    })
  }

  async clearWait(swarmId, member) {
    return this.serial(swarmId, async () => {
      const roster = await readJson(this.paths(swarmId).roster, { members: [], waits: [] })
      const waits = Array.isArray(roster.waits) ? roster.waits : []
      const next = waits.filter(wait => wait.member !== member)
      if (next.length === waits.length) return false
      await writeJson(this.paths(swarmId).roster, { ...roster, waits: next })
      return true
    })
  }

  /** @returns {Promise<object[]>} */
  async listWaits(swarmId) {
    const roster = await readJson(this.paths(swarmId).roster, { members: [], waits: [] })
    return Array.isArray(roster.waits) ? roster.waits : []
  }
}
