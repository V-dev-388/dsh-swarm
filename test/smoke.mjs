/**
 * Smoke test for the swarm store and mention rules. Runs on plain Node with no
 * DSH runtime: `node test/smoke.mjs`.
 */
import { mkdtemp, rm, appendFile, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SwarmStore } from '../src/store.js'
import { parseMentions, resolveMentions, shouldWake, stripMentionInertText, isValidMemberName } from '../src/mentions.js'

let pass = 0
let fail = 0
const eq = (got, want, label) => {
  const a = JSON.stringify(got)
  const b = JSON.stringify(want)
  if (a === b) {
    pass++
    console.log('  ok', label)
  } else {
    fail++
    console.log('  FAIL', label, '\n    got:', a, '\n    want:', b)
  }
}

console.log('== mentions ==')
eq(parseMentions('@a hi @b'), ['a', 'b'], 'basic')
eq(parseMentions('mail me@@a'), [], 'escaped @@')
eq(parseMentions('no mentions'), [], 'none')
eq(resolveMentions(['all'], ['x', 'y']), { resolved: ['x', 'y'], unresolved: [] }, '@all expands')
eq(resolveMentions(['x', 'ghost'], ['x']), { resolved: ['x'], unresolved: ['ghost'] }, 'unresolved')
eq(parseMentions('run `@all expands` test'), [], 'inline code mention inert')
eq(parseMentions('```\n@x do\n``` then @y'), ['y'], 'fence mention inert')
eq(parseMentions('~~~\n@all hi\n~~~ later @z'), ['z'], 'tilde fence mention inert')
eq(parseMentions('text `` `@a` `` and @b'), ['b'], 'inline code nested mention inert')
eq(parseMentions('@real says `ping @all` ok'), ['real'], 'span-trapped mention inert, prose kept')
eq(parseMentions('@al`q`l'), [], 'stripped span does not fuse mention')
eq(parseMentions('hi @`zzz`alpha now'), [], 'stripped span fusing suffix dropped')
eq(parseMentions('````\n```\n@x inside\n```\n````'), [], '4-tick fence traps inner 3-tick')
eq(parseMentions('`````\n````\n@x\n````\n`````'), [], '5-tick fence traps inner 4-tick')
eq(parseMentions('see @w1 and @w1 again'), ['w1'], 'dedup order kept')
eq(parseMentions('see https://example.com/@user for @real'), ['real'], 'url mention inert')
eq(parseMentions('https://a.com/@x'), [], 'bare url mention inert')
eq(parseMentions('http://a.com/@x then @y, ok?'), ['y'], 'http url + trailing punctuation')
eq(parseMentions('mail me@@a and see https://e.com/@a'), [], 'url does not break @@ escape')
eq(stripMentionInertText('`@all` says hi'), ' says hi', 'strip inline code')

// A code span is resolved per paragraph, not per line: CommonMark turns the
// line break inside one into a space, so a backtick opened on one line pairs
// with one closed on the next. A line-oriented stripper leaks the mention that
// the rendered text shows as code.
eq(parseMentions('a `start\n@all end` tail'), [], 'cross-line inline code inert')
eq(parseMentions('a `start\n\n@all end` tail'), ['all'], 'blank line ends the paragraph, so the span does not close')

// Quoted material is somebody else's words, so a mention in it never fires —
// the same rule as a code block.
eq(parseMentions('> @all quoted'), [], 'blockquote mention inert')
eq(parseMentions('>> @all deep'), [], 'nested blockquote mention inert')
eq(parseMentions('> @all\n\n@real hi'), ['real'], 'prose after a blockquote still fires')
eq(parseMentions('> ```\n> @all\n> ```'), [], 'fence inside a blockquote stays inert')

// A stray backtick is a literal in CommonMark, not an unclosed span. Swallowing
// the rest of the line would drop a real mention that follows it.
eq(parseMentions('b` @all'), ['all'], 'a stray backtick does not swallow the rest of the line')
eq(parseMentions('`a\n\nb` @all'), ['all'], 'an unpaired backtick across a blank line leaves the mention live')

// Any scheme-qualified URL is one inert token, not just http(s): a path segment
// like `ftp://h/@u` is not an @mention.
eq(parseMentions('ftp://e.com/@u then @real'), ['real'], 'non-http scheme url inert')
eq(parseMentions('www.e.com/@u then @real'), ['real'], 'bare www host url inert')

// A `/` immediately before the `@` makes it an address, not an addressee: the
// text is a path or a bare host, and waking a member because a file path
// contains its name is a false positive with no upside.
eq(parseMentions('src/@all/file'), [], 'a path segment is not a mention')
eq(parseMentions('example.com/@all'), [], 'a bare host path is not a mention')
eq(parseMentions('@reviewer/checker go'), ['reviewer'], 'a slash after the name still parses')
eq(isValidMemberName('runner'), true, 'valid member name')
eq(isValidMemberName('Parser'), false, 'uppercase name rejected')
eq(isValidMemberName('lead'), false, 'reserved name rejected')
eq(isValidMemberName('all'), false, 'broadcast word rejected')
eq(isValidMemberName('9x'), false, 'digit-lead name rejected')
eq(isValidMemberName('a'.repeat(33)), false, 'overlong name rejected')

console.log('\n== shouldWake ==')
const post = { mentions: ['x'] }
eq(shouldWake({ name: 'x', wakeMode: 'mentions', killed: false }, post, false), true, 'named wakes')
eq(shouldWake({ name: 'y', wakeMode: 'mentions', killed: false }, post, false), false, 'unnamed sleeps')
eq(shouldWake({ name: 'y', wakeMode: 'anything', killed: false }, post, false), true, 'anything wakes')
eq(shouldWake({ name: 'x', wakeMode: 'mentions', killed: true }, post, false), false, 'killed never wakes')
eq(shouldWake({ name: 'y', wakeMode: 'mentions', killed: false }, post, true), true, '@all wakes')

console.log('\n== store ==')
const root = await mkdtemp(join(tmpdir(), 'swarm-smoke-'))
const SID = 'sess-1'
const store = new SwarmStore(root)

await store.ensureSwarm(SID, 'demo')
eq((await store.getSwarm(SID)).title, 'demo', 'ensure + title')

const posts = await Promise.all(
  Array.from({ length: 20 }, (_, i) =>
    store.appendPost(SID, { author: 'a', text: 'm' + i, time: i, kind: 'post', mentions: [] })),
)
eq(posts.map(p => p.seq).sort((x, y) => x - y), Array.from({ length: 20 }, (_, i) => i + 1), 'concurrent seq unique')

eq((await new SwarmStore(root).readBoard(SID)).length, 20, 'reopen sees every post')

const page = await store.readPosts(SID, 5, 3)
eq(page.posts.map(p => p.seq), [6, 7, 8], 'since/limit window')
eq(page.latestSeq, 20, 'latestSeq')
eq(page.truncated, true, 'truncated')

await store.appendPost(SID, { author: 'a', text: 'dup', time: 0, kind: 'post', mentions: [], requestId: 'r1' })
eq((await store.findPostByRequestId(SID, 'r1')).text, 'dup', 'requestId lookup')

await store.putMember(SID, { name: 'w1', role: 'worker', wakeMode: 'mentions', addedAt: 1, lastReadSeq: 0, lastNotifiedSeq: 0, killed: false })
eq((await store.getMember(SID, 'w1')).name, 'w1', 'putMember')
await store.updateMember(SID, 'w1', m => ({ ...m, lastReadSeq: 7 }))
eq((await store.getMember(SID, 'w1')).lastReadSeq, 7, 'updateMember')

await store.putWait(SID, { member: 'w1', since: 3, parkedAt: 1 })
eq((await store.listWaits(SID)).length, 1, 'putWait')
await store.clearWait(SID, 'w1')
eq((await store.listWaits(SID)).length, 0, 'clearWait')

await appendFile(join(root, 'swarms', encodeURIComponent(SID), 'board.jsonl'), '{"seq":999,"torn\n', 'utf8')
eq((await new SwarmStore(root).readBoard(SID)).length, 21, 'torn trailing line dropped')

// A torn line carrying a HIGH seq is the reuse scenario that kills the old
// implementation: parseBoard drops the torn line, the old tail-based
// `rows.at(-1).seq + 1` computes 21+1=22 and REUSES the seq the torn line had
// already claimed. The persisted counter must be the high-water mark instead.
// (A torn line with a low seq — e.g. {"seq":999 above — does NOT discriminate:
// both implementations answer 22, so it is kept only as a parse check.)
{
  const tRoot = await mkdtemp(join(tmpdir(), 'swarm-smoke-torn-'))
  const T = 'torn-1'
  const tDir = join(tRoot, 'swarms', encodeURIComponent(T))
  await mkdir(join(tDir), { recursive: true })
  // 21 valid rows (seq 1..21), then a torn row whose payload had claimed seq 22.
  await writeFile(join(tDir, 'board.jsonl'),
    Array.from({ length: 21 }, (_, i) =>
      JSON.stringify({ author: 'a', text: 'p' + (i + 1), time: i, kind: 'post', mentions: [], seq: i + 1 })).join('\n')
    + '\n{"seq":22,"torn\n')
  // The crash happened after the counter was committed: counter says 22.
  await writeFile(join(tDir, 'counter.json'), JSON.stringify({ seq: 22 }))
  const tStore = new SwarmStore(tRoot)
  const tNext = await tStore.appendPost(T, { author: 'a', text: 'after-torn', time: 99, kind: 'post', mentions: [] })
  eq(tNext.seq, 23, 'high-seq torn line does not reuse seq (old impl fails here)')
  const tBoard = (await tStore.readBoard(T)).map(p => p.seq)
  eq(new Set(tBoard).size, tBoard.length, 'board seqs unique after high-seq torn tail')
  await rm(tRoot, { recursive: true, force: true })
}

// Counter file must agree with the board's max seq (the torn 999 line was
// dropped by the parser, so the board max is still 21; nothing appended since).
const counterRead = JSON.parse(await readFile(join(root, 'swarms', encodeURIComponent(SID), 'counter.json'), 'utf8'))
eq(counterRead.seq, 21, 'counter.json matches board max seq')

// Crash state where the counter lags the board (append succeeded, counter write
// failed in the old order): the next append must reserve seq = board max + 1,
// never reuse a seq already on disk. counter is committed before the board line.
{
  const cRoot = await mkdtemp(join(tmpdir(), 'swarm-smoke-crash-'))
  const C = 'crash-1'
  const cDir = join(cRoot, 'swarms', encodeURIComponent(C))
  await mkdir(join(cDir), { recursive: true })
  await writeFile(join(cDir, 'board.jsonl'),
    [1, 2, 3].map(s => JSON.stringify({ author: 'a', text: 'p' + s, time: s, kind: 'post', mentions: [], seq: s })).join('\n') + '\n')
  await writeFile(join(cDir, 'counter.json'), JSON.stringify({ seq: 2 }))
  const cStore = new SwarmStore(cRoot)
  const cNext = await cStore.appendPost(C, { author: 'a', text: 'four', time: 4, kind: 'post', mentions: [] })
  eq(cNext.seq, 4, 'seq not reused when counter lags board')
  const cBoard = (await cStore.readBoard(C)).map(p => p.seq)
  eq(new Set(cBoard).size, cBoard.length, 'board seqs stay unique after lagged counter')
  await rm(cRoot, { recursive: true, force: true })
}

// A corrupt (float) counter must not leak a non-integer seq: the tool schema
// declares seq as integer, so a junk counter is ignored and reconciled from
// the board instead of propagating 3.5 → 4.5.
{
  const fRoot = await mkdtemp(join(tmpdir(), 'swarm-smoke-float-'))
  const F = 'float-1'
  const fDir = join(fRoot, 'swarms', encodeURIComponent(F))
  await mkdir(join(fDir), { recursive: true })
  await writeFile(join(fDir, 'board.jsonl'),
    JSON.stringify({ author: 'a', text: 'p1', time: 1, kind: 'post', mentions: [], seq: 1 }) + '\n')
  await writeFile(join(fDir, 'counter.json'), JSON.stringify({ seq: 3.5 }))
  const fStore = new SwarmStore(fRoot)
  const fNext = await fStore.appendPost(F, { author: 'a', text: 'n', time: 2, kind: 'post', mentions: [] })
  eq(fNext.seq, 2, 'float counter ignored, seq stays integer')
  eq(Number.isInteger(fNext.seq), true, 'appendPost never returns non-integer seq')
  await rm(fRoot, { recursive: true, force: true })
}

// Two SwarmStore instances in one process share process.pid, so a pid-only
// temp-file suffix used to make their atomic writes collide. Both instances
// appending concurrently must yield every post and all-unique seqs.
{
  const dRoot = await mkdtemp(join(tmpdir(), 'swarm-smoke-dual-'))
  const D = 'dual-1'
  const a = new SwarmStore(dRoot)
  const b = new SwarmStore(dRoot)
  await a.ensureSwarm(D, 't')
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
    (i % 2 ? a : b).appendPost(D, { author: 'x', text: 'm' + i, time: i, kind: 'post', mentions: [] })))
  eq(results.filter(r => r.status === 'fulfilled').length, 20, 'dual-instance append all succeed')
  const dBoard = (await a.readBoard(D)).map(p => p.seq)
  eq(dBoard.length, 20, 'dual-instance board sees every row')
  eq(new Set(dBoard).size, 20, 'dual-instance seqs all unique')
  // Fix 3: the board append runs inside the lock, so lines land in seq order
  // (an interleaved append used to produce e.g. [1,3,2,5,4]).
  eq(JSON.stringify(dBoard), JSON.stringify([...dBoard].sort((x, y) => x - y)), 'dual-instance board in seq order')
  await rm(dRoot, { recursive: true, force: true })
}

// A torn tail WITHOUT its trailing newline is the data-loss scenario: naive
// appendFile splices the new post onto the fragment, forming one long corrupt
// line that parseBoard drops — the new post is permanently invisible AND its
// seq is reused. The old implementation fails both assertions below (the new
// post is not readable back). appendPost must repair the tail first.
{
  const nRoot = await mkdtemp(join(tmpdir(), 'swarm-smoke-noeol-'))
  const N = 'noeol-1'
  const nDir = join(nRoot, 'swarms', encodeURIComponent(N))
  await mkdir(join(nDir), { recursive: true })
  const nStore = new SwarmStore(nRoot)
  for (let i = 0; i < 5; i++) {
    await nStore.appendPost(N, { author: 'a', text: 'm' + i, time: i, kind: 'post', mentions: [] })
  }
  // Crash mid-append: a fragment with no trailing newline, claiming seq 6.
  await appendFile(join(nDir, 'board.jsonl'), '{"seq":6,"torn', 'utf8')
  await writeFile(join(nDir, 'counter.json'), JSON.stringify({ seq: 6 }))
  const nNext = await nStore.appendPost(N, { author: 'a', text: 'after-torn', time: 9, kind: 'post', mentions: [] })
  eq(nNext.seq, 7, 'no-newline torn tail does not reuse seq (old impl fails here)')
  const nRows = await nStore.readBoard(N)
  eq(nRows.some(r => r.text === 'after-torn'), true, 'post after newline-less torn tail is readable (old impl fails here)')
  const nSeqs = nRows.map(p => p.seq)
  eq(new Set(nSeqs).size, nSeqs.length, 'board seqs unique after newline-less torn tail')
  await rm(nRoot, { recursive: true, force: true })
}

// Lock timing invariant (pure logic, no real waiting): a waiter must outlive
// the staleness horizon, or a crash's leftover lock file makes every post in
// the window fail — the old 5s deadline < 10s stale age had exactly that bug.
{
  const { LOCK_TIMING } = await import('../src/store.js')
  eq(LOCK_TIMING.waitMs > LOCK_TIMING.staleMs, true, 'lock wait deadline outlives stale horizon')
}

console.log('\n== runtime binding ==')
const { SwarmRuntime, SwarmError } = await import('../src/runtime.js')
const runRoot = await mkdtemp(join(tmpdir(), 'swarm-rt-'))
const runStore = new SwarmStore(runRoot)
const RSID = 'rt-1'
await runStore.ensureSwarm(RSID, 'rt')
for (const name of ['alpha', 'beta', 'gamma']) {
  await runStore.putMember(RSID, { name, role: 'worker', wakeMode: 'mentions', addedAt: 1, lastReadSeq: 0, lastNotifiedSeq: 0, killed: false })
}

let descendants = [
  { kind: 'child', id: 'sess-alpha', path: 'alpha', activity: 'running', mode: 'continuable' },
  { kind: 'child', id: 'sess-beta', path: 'beta', activity: 'inactive', mode: 'continuable' },
  { kind: 'child', id: 'sess-once', path: 'onceler', activity: 'inactive', mode: 'one-shot' },
  { kind: 'diagnostic', id: 'd1', reason: 'unreachable' },
]
const stubCtx = { subagents: { listDescendants: async () => descendants } }
const rt = new SwarmRuntime({ store: runStore, ctx: stubCtx, config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 } })

eq((await rt.bindSessionIds(RSID)).sort(), ['alpha', 'beta'], 'bindSessionIds matches by path')
eq((await runStore.getMember(RSID, 'alpha')).sessionId, 'sess-alpha', 'sessionId written back')
eq((await runStore.getMember(RSID, 'beta')).sessionId, 'sess-beta', 'inactive child still binds')
eq((await runStore.getMember(RSID, 'gamma')).sessionId, undefined, 'unmatched member untouched')
eq((await rt.bindSessionIds(RSID)), [], 'idempotent second pass')

stubCtx.subagents.listDescendants = async () => { throw new Error('host unavailable') }
await runStore.updateMember(RSID, 'gamma', m => ({ ...m, sessionId: undefined }))
eq((await rt.bindSessionIds(RSID)), [], 'listDescendants failure degrades silently')
eq((await runStore.getMember(RSID, 'gamma')).sessionId, undefined, 'failed pass writes nothing')

let nameError
try {
  await rt.addMember(RSID, { name: 'Bad_Name' })
} catch (error) {
  nameError = error
}
eq(nameError instanceof SwarmError && nameError.code === 'INVALID_MEMBER_NAME', true, 'addMember rejects invalid name')
eq(nameError.message.includes('/^[a-z][a-z0-9-]{0,31}$/'), true, 'error message states the rule')

// One-shot children never bind: sendMessage cannot reach them.
await runStore.putMember(RSID, { name: 'onceler', role: 'worker', wakeMode: 'mentions', addedAt: 1, lastReadSeq: 0, lastNotifiedSeq: 0, killed: false })
stubCtx.subagents.listDescendants = async () => descendants
await rt.bindSessionIds(RSID)
eq((await runStore.getMember(RSID, 'onceler')).sessionId, undefined, 'one-shot child never binds')

// null sessionId is retried, not stuck: a binding that did not stick must not
// permanently lock a member out of the next binding pass.
await runStore.updateMember(RSID, 'gamma', m => ({ ...m, sessionId: null }))
stubCtx.subagents.listDescendants = async () => [
  { kind: 'child', id: 'sess-gamma', path: 'gamma', activity: 'inactive', mode: 'continuable' },
]
eq((await rt.bindSessionIds(RSID)), ['gamma'], 'null sessionId retried on next pass')
eq((await runStore.getMember(RSID, 'gamma')).sessionId, 'sess-gamma', 'null sessionId rebound')

console.log('\n== post wake reporting ==')
// Each scenario gets a fresh swarm on the real store: post() mutates cursors,
// and lastNotifiedSeq suppression would bleed between cases on a shared board.
async function freshPostSwarm(members, { descendants = [], sendMessage } = {}) {
  const sRoot = await mkdtemp(join(tmpdir(), 'swarm-post-'))
  const sStore = new SwarmStore(sRoot)
  const sid = 'ps'
  await sStore.ensureSwarm(sid, 'ps')
  for (const m of members) {
    await sStore.putMember(sid, { role: 'worker', wakeMode: 'mentions', addedAt: 1, lastReadSeq: 0, lastNotifiedSeq: 0, killed: false, ...m })
  }
  const sCtx = {
    subagents: {
      listDescendants: async () => descendants,
      ...(sendMessage ? { sendMessage } : {}),
    },
    ...(sendMessage !== undefined ? { agents: { list: () => [{ id: sid }] } } : {}),
  }
  const sRt = new SwarmRuntime({ store: sStore, ctx: sCtx, config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 } })
  return { sRt, sStore, sid, sRoot }
}

const pick = (r, { woken = [], unresolved = [], undelivered = [] }) => {
  eq(r.woken, woken, 'woken: ' + r.post.seq + ' ' + r.post.text)
  eq(r.unresolved, unresolved, 'unresolved: ' + r.post.seq + ' ' + r.post.text)
  eq(r.undelivered, undelivered, 'undelivered: ' + r.post.seq + ' ' + r.post.text)
}

// 1. named member, no sessionId anywhere -> honest undelivered
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha' }])
  pick(await sRt.post('ps', { author: 'lead', text: '@alpha hello' }),
    { undelivered: ['alpha'] })
  await rm(sRoot, { recursive: true, force: true })
}

// 2. named, bound, sendMessage throws -> undelivered, post survives
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha', sessionId: 'sess-alpha' }],
    { sendMessage: async () => { throw new Error('boom') } })
  const r = await sRt.post('ps', { author: 'lead', text: '@alpha case2' })
  eq(r instanceof Error, false, 'case2 post survives delivery failure')
  pick(r, { undelivered: ['alpha'] })
  await rm(sRoot, { recursive: true, force: true })
}

// 3. named, bound, delivered -> woken
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha', sessionId: 'sess-alpha' }],
    { sendMessage: async () => {} })
  pick(await sRt.post('ps', { author: 'lead', text: '@alpha case3' }),
    { woken: ['alpha'] })
  await rm(sRoot, { recursive: true, force: true })
}

// 4. not named, mentions mode, no @all -> nobody wakes, nothing reported
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha', sessionId: 'sess-alpha' }],
    { sendMessage: async () => {} })
  pick(await sRt.post('ps', { author: 'lead', text: 'not naming anyone' }), {})
  await rm(sRoot, { recursive: true, force: true })
}

// 5. not named, anything mode, delivered -> woken
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'beta', wakeMode: 'anything', sessionId: 'sess-beta' }],
    { sendMessage: async () => {} })
  pick(await sRt.post('ps', { author: 'lead', text: 'broadcast to anything only' }),
    { woken: ['beta'] })
  await rm(sRoot, { recursive: true, force: true })
}

// 6. author names itself -> neither woken nor undelivered
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha', sessionId: 'sess-alpha' }],
    { sendMessage: async () => { throw new Error('must not be called') } })
  pick(await sRt.post('ps', { author: 'alpha', text: '@alpha self note' }), {})
  await rm(sRoot, { recursive: true, force: true })
}

// 7. killed member named -> filtered from live, lands in unresolved
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha', killed: true }])
  pick(await sRt.post('ps', { author: 'lead', text: '@alpha are you there' }),
    { unresolved: ['alpha'] })
  await rm(sRoot, { recursive: true, force: true })
}

// 8. named non-member -> unresolved, never undelivered
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha', sessionId: 'sess-alpha' }],
    { sendMessage: async () => {} })
  pick(await sRt.post('ps', { author: 'lead', text: '@ghost hello' }),
    { unresolved: ['ghost'] })
  await rm(sRoot, { recursive: true, force: true })
}

// 9. duplicate requestId -> all three arrays empty
{
  const { sRt, sRoot } = await freshPostSwarm([{ name: 'alpha', sessionId: 'sess-alpha' }],
    { sendMessage: async () => {} })
  const first = await sRt.post('ps', { author: 'lead', text: '@alpha once', requestId: 'q1' })
  eq(first.duplicate, false, 'first request is not duplicate')
  const again = await sRt.post('ps', { author: 'lead', text: '@alpha once', requestId: 'q1' })
  eq(again.duplicate, true, 'repeated requestId is duplicate')
  pick(again, {})
  await rm(sRoot, { recursive: true, force: true })
}

await rm(runRoot, { recursive: true, force: true })

// ── add brief and the four-state roster ─────────────────────────────────────
// `add` with a brief must leave the worker one board post that names it, so
// its first waking message already carries the task; `status` must say whether
// each member is free capacity (waiting), busy (working), not running
// (stopped), or gone (killed).
{
  console.log('\n== add brief + member state ==')
  const aRoot = await mkdtemp(join(tmpdir(), 'swarm-add-'))
  const aStore = new SwarmStore(aRoot)
  const A = 'add-1'
  await aStore.ensureSwarm(A, 'add')

  // No subagent tree at all: every live member must read as `stopped`, and the
  // brief must still land on the board even though nothing received it.
  const aRt = new SwarmRuntime({
    store: aStore,
    ctx: { subagents: { listDescendants: async () => [] } },
    config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 },
  })

  const { member, post } = await aRt.addMember(A, {
    name: 'builder',
    brief: 'You own src/a.js. Post [done] with the diff.',
  })
  eq(member.name, 'builder', 'addMember returns the roster row')
  eq(post.post.seq, 1, 'brief is posted as the first board message')
  eq(post.post.kind, 'brief', 'brief post carries kind "brief"')
  eq(post.post.text, '@builder You own src/a.js. Post [done] with the diff.', 'brief is addressed to the member')
  eq(post.post.mentions, ['builder'], 'brief mentions the member')
  eq(post.undelivered, ['builder'], 'a brief nobody can receive is reported undelivered, not silently dropped')
  eq((await aStore.readPosts(A, 0, 10)).posts.length, 1, 'brief is readable from the board')

  // Without a brief nothing is posted.
  const { post: none } = await aRt.addMember(A, { name: 'quiet' })
  eq(none, null, 'add without a brief posts nothing')
  eq((await aStore.readPosts(A, 0, 10)).posts.length, 1, 'board unchanged by a brief-less add')

  // Four-state derivation. listDescendants is the only source of liveness.
  let descendants = [
    { kind: 'child', id: 'sess-a', path: 'builder', activity: 'running' },
    { kind: 'child', id: 'sess-b', path: 'quiet', activity: 'inactive' },
  ]
  const statesRt = new SwarmRuntime({
    store: aStore,
    ctx: { subagents: { listDescendants: async () => descendants } },
    config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 },
  })
  await statesRt.addMember(A, { name: 'gone' })
  await statesRt.killMember(A, 'gone')
  let st = await statesRt.status(A)
  const stateOf = name => st.members.find(m => m.name === name).state
  eq(stateOf('builder'), 'working', 'running child reads as working')
  eq(stateOf('quiet'), 'waiting', 'inactive child reads as waiting')
  eq(stateOf('gone'), 'killed', 'killed member reads as killed')

  // Kill must stop the subagent, not just paint the roster row.
  //
  // The old implementation only set `killed: true`, so a member shown as dead
  // on the board kept writing files. These assertions pin the two halves
  // together: the interrupt actually reaches DSH, and the roster still records
  // the death.
  {
    const kRoot = await mkdtemp(join(tmpdir(), 'swarm-kill-'))
    const kStore = new SwarmStore(kRoot)
    const K = 'kill-1'
    await kStore.ensureSwarm(K, 'kill')
    const calls = []
    let interruptThrows = null
    const liveRoot = { id: K }
    const kRt = new SwarmRuntime({
      store: kStore,
      ctx: {
        agents: { list: () => [liveRoot] },
        subagents: {
          listDescendants: async () => [],
          interrupt: async (sessionId, authority) => {
            if (interruptThrows) throw interruptThrows
            calls.push({ sessionId, authority })
          },
        },
      },
      config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 },
    })

    // No session yet: nothing was ever running, so nothing to stop.
    await kRt.addMember(K, { name: 'unstarted' })
    const r1 = await kRt.killMember(K, 'unstarted')
    eq(r1.interrupt, 'no-session', 'a member that never started reports no-session')
    eq(calls.length, 0, 'no interrupt is attempted without a session id')
    eq(r1.member.killed, true, 'it is still marked killed')

    // Bound member: the interrupt must carry that session and the live root.
    await kStore.updateMember(K, 'unstarted', m => ({ ...m, sessionId: 'sess-42' }))
    const r2 = await kRt.killMember(K, 'unstarted')
    eq(r2.interrupt, 'sent', 'a bound member reports the interrupt as sent')
    eq(calls.length, 1, 'exactly one interrupt was issued')
    eq(calls[0].sessionId, 'sess-42', 'the interrupt targets the member session')
    eq(calls[0].authority, liveRoot, 'the authority is the live root agent of this swarm')
    eq(r2.member.killed, true, 'the roster row is marked killed after a successful stop')

    // DSH refuses (unauthorized / already finished): report it, still mark dead.
    interruptThrows = new Error('UNAUTHORIZED')
    await kStore.updateMember(K, 'unstarted', m => ({ ...m, killed: false }))
    const r3 = await kRt.killMember(K, 'unstarted')
    eq(r3.interrupt, 'failed', 'a refused interrupt is reported as failed, not as success')
    eq(r3.member.killed, true, 'the member is still marked killed when the stop fails')

    // No live root to act as authority: same honest failure.
    const orphanRt = new SwarmRuntime({
      store: kStore,
      ctx: { agents: { list: () => [] }, subagents: { listDescendants: async () => [], interrupt: async () => {} } },
      config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 },
    })
    await kStore.updateMember(K, 'unstarted', m => ({ ...m, killed: false }))
    const r4 = await orphanRt.killMember(K, 'unstarted')
    eq(r4.interrupt, 'failed', 'no live authority reports failed')

    // A host without the interrupt API must say so rather than claim a stop.
    const bareRt = new SwarmRuntime({
      store: kStore,
      ctx: { subagents: { listDescendants: async () => [] } },
      config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 },
    })
    await kStore.updateMember(K, 'unstarted', m => ({ ...m, killed: false }))
    const r5 = await bareRt.killMember(K, 'unstarted')
    eq(r5.interrupt, 'unavailable', 'a host without interrupt reports unavailable')

    await rm(kRoot, { recursive: true, force: true })
  }

  // A roster member with no subagent at all is stopped, not waiting: a post
  // naming it is what revives it.
  descendants = []
  st = await statesRt.status(A)
  eq(stateOf('builder'), 'stopped', 'member with no live child reads as stopped')

  // The tree must carry parent/child shape, not just activity: it is the only
  // source of "who created whom", since the board records speech, not spawning.
  descendants = [
    { kind: 'child', id: 's-top', path: 'builder', activity: 'running', depth: 1, mode: 'continuable', hasChildren: true },
    { kind: 'child', id: 's-sub', path: 'builder/helper', activity: 'inactive', depth: 2, mode: 'continuable', hasChildren: false },
    { kind: 'diagnostic', id: 'd-x', reason: 'unavailable' },
  ]
  const treeOut = await statesRt.memberTree(A, await aStore.listMembers(A))
  eq(treeOut.tree.length, 2, 'diagnostic rows are not tree nodes')
  const top = treeOut.tree.find(n => n.path === 'builder')
  const sub = treeOut.tree.find(n => n.path === 'builder/helper')
  eq(top.name, 'builder', 'top-level node name is its path')
  eq(top.parentPath, '', 'top-level node has no parent path')
  eq(sub.name, 'helper', 'nested node name is the last path segment')
  eq(sub.parentPath, 'builder', 'nested node records its creator path')
  eq(sub.depth, 2, 'nested node depth is preserved')
  eq(sub.nested, true, 'a child of a child is marked nested')
  eq(top.nested, false, 'a direct child of the coordinator is not nested')

  // DSH allows recursive delegation (maxDepth 2 is a normal setting), so the
  // tree must survive a third level instead of collapsing it to depth 1.
  descendants = [
    { kind: 'child', id: 's1', path: 'lead-worker', activity: 'running', depth: 1, mode: 'continuable' },
    { kind: 'child', id: 's2', path: 'lead-worker/sub', activity: 'inactive', depth: 2, mode: 'continuable' },
    { kind: 'child', id: 's3', path: 'lead-worker/sub/deep', activity: 'inactive', depth: 3, mode: 'continuable' },
  ]
  const deep = await statesRt.memberTree(A, await aStore.listMembers(A))
  const d3 = deep.tree.find(n => n.path === 'lead-worker/sub/deep')
  eq(d3.name, 'deep', 'a depth-3 node keeps its own name')
  eq(d3.parentPath, 'lead-worker/sub', 'a depth-3 node names its immediate creator')
  eq(d3.depth, 3, 'a depth-3 node keeps depth 3, not flattened to 1')

  // Diagnosing a flat graph: "no subagent service" and "members have no
  // children" look identical in the drawing but are different problems.
  const described = await statesRt.describeTree(A)
  eq(described.available, true, 'describeTree reports the service as available')
  eq(described.count, 3, 'describeTree counts every row the host returned')
  const row = described.rows.find(r => r.path === 'lead-worker/sub/deep')
  eq(row.depth, 3, 'describeTree passes depth through verbatim')
  eq(row.kind, 'child', 'describeTree keeps the row kind')

  // A host without the subagent service must degrade, not throw.
  const noHost = new SwarmRuntime({
    store: aStore,
    ctx: {},
    config: { maxMembers: 12, maxPostChars: 1000, waitTimeoutMs: 1000 },
  })
  st = await noHost.status(A)
  eq(stateOf('quiet'), 'stopped', 'missing subagent service degrades to stopped')
  const noHostTree = await noHost.describeTree(A)
  eq(noHostTree.available, false, 'describeTree says unavailable without the service')

  // A null session id must be omitted, not emitted: the tool schema declares
  // sessionId as a string, and a null would fail the tool-output check.
  await aStore.putMember(A, {
    name: 'nullsid', role: 'worker', wakeMode: 'mentions', addedAt: 1,
    lastReadSeq: 0, lastNotifiedSeq: 0, killed: false, sessionId: null,
  })
  const nullMember = (await statesRt.status(A)).members.find(m => m.name === 'nullsid')
  eq('sessionId' in nullMember, false, 'a null sessionId is omitted from status, not emitted')

  await rm(aRoot, { recursive: true, force: true })
}

// ── role guidance rides with the brief ──────────────────────────────────────
// The three reasoning instructions are role-specific on purpose: a verifier
// told to trace second-order effects and an implementer told to falsify its own
// work would both be doing the other's job.
{
  console.log('\n== role guidance ==')
  const gRoot = await mkdtemp(join(tmpdir(), 'swarm-guide-'))
  const gStore = new SwarmStore(gRoot)
  const G = 'guide-1'
  await gStore.ensureSwarm(G, 'guide')
  const gRt = new SwarmRuntime({
    store: gStore,
    ctx: { subagents: { listDescendants: async () => [] } },
    config: { maxMembers: 12, maxPostChars: 8000, waitTimeoutMs: 1000 },
  })
  // Mirrors index.js: the host injects the role -> guidance table.
  gRt.guidanceFor = role => (role === 'verifier'
    ? 'Your value is in falsification, not confirmation.'
    : 'Trace its second- and third-order effects.')

  const { post: workerPost } = await gRt.addMember(G, {
    name: 'builder', role: 'worker', brief: 'Own src/a.js.',
  })
  eq(workerPost.post.text.startsWith('@builder Own src/a.js.'), true, 'brief text comes first')
  eq(workerPost.post.text.includes('second- and third-order effects'), true,
    'a worker brief carries the second-order guidance')

  const { post: verifierPost } = await gRt.addMember(G, {
    name: 'checker', role: 'verifier', brief: 'Check #1.',
  })
  eq(verifierPost.post.text.includes('falsification'), true,
    'a verifier brief carries the falsification guidance')
  eq(verifierPost.post.text.includes('second- and third-order'), false,
    'a verifier is not given the implementer guidance')

  // No guidance table (a host that did not inject one) must not break add.
  const bare = new SwarmRuntime({
    store: gStore,
    ctx: { subagents: { listDescendants: async () => [] } },
    config: { maxMembers: 12, maxPostChars: 8000, waitTimeoutMs: 1000 },
  })
  const { post: barePost } = await bare.addMember(G, { name: 'plain', brief: 'Just do it.' })
  eq(barePost.post.text, '@plain Just do it.', 'without a guidance table the brief is posted verbatim')

  await rm(gRoot, { recursive: true, force: true })
}

// ── panel swarm selection ───────────────────────────────────────────────────
// The panel must show the swarm being used, not whichever was created last: a
// second session that only ran `swarm title` creates a newer swarm with almost
// no posts, and picking it would show somebody else's empty board.
{
  console.log('\n== panel swarm selection ==')
  const pRoot = await mkdtemp(join(tmpdir(), 'swarm-pick-'))
  const pStore = new SwarmStore(pRoot)
  const pRt = new SwarmRuntime({
    store: pStore,
    ctx: { subagents: { listDescendants: async () => [] } },
    config: { maxMembers: 12, maxPostChars: 8000, waitTimeoutMs: 1000 },
  })

  // Older swarm with real traffic.
  await pStore.ensureSwarm('busy', 'the one being used')
  for (let i = 0; i < 5; i++) {
    await pStore.appendPost('busy', { author: 'lead', text: 'p' + i, time: i, kind: 'post', mentions: [] })
  }
  // Newer swarm with a single post.
  await pStore.ensureSwarm('fresh', 'created later, barely used')
  await pStore.appendPost('fresh', { author: 'lead', text: 'only', time: 99, kind: 'post', mentions: [] })

  eq(await pRt.mostRecentSwarmId(), 'busy', 'the panel picks the active swarm, not the newest')
  const listed = await pRt.listSwarms()
  eq(listed.map(x => x.swarmId), ['busy', 'fresh'], 'swarm list is ordered by activity')

  // Per-Session isolation: a Session that never used the swarm has no swarm,
  // and must show nothing rather than borrowing another Session's members.
  eq(await pRt.hasSwarm('busy'), true, 'a Session that used the swarm has one')
  eq(await pRt.hasSwarm('never-used-swarm'), false, 'a Session with no swarm reports none')
  eq(await pRt.hasSwarm(''), false, 'an empty id has no swarm')

  await rm(pRoot, { recursive: true, force: true })
}

await rm(root, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
