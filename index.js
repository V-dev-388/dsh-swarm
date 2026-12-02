/**
 * Host half of the dsh-swarm bundle.
 *
 * Registers the swarm tools and a read-only HTTP snapshot route for the browser
 * panel.
 *
 * Dependency note: a bundle installed by directory link is loaded from its own
 * path, and the hosting profile cannot resolve `zod`, `@deepseek-ai/dsh-tools`
 * or `@deepseek-ai/dsh-storage-domain` from disk — they ship inside the app
 * archive. This plugin therefore imports no DSH package at runtime: the store
 * uses Node built-ins, the tools are plain `ToolDefinition` objects, and the
 * browser projection is a plain route rather than a Typert Remote (which would
 * need generated bindings).
 */
import { SwarmRuntime } from './src/runtime.js'
import { SwarmStore } from './src/store.js'
import { registerSwarmTools } from './src/tools/index.js'

/** Cordis plugin name. */
export const name = 'dsh-swarm'

/** Services this plugin requires. */
export const inject = ['tools', 'subagents', 'agents', 'systemPrompt', 'webServer']

/** HTTP path the browser panel reads. */
const SNAPSHOT_PATH = '/plugins/dsh-swarm/snapshot'

/** HTTP path the browser panel subscribes to for live pushes. */
const STREAM_PATH = '/plugins/dsh-swarm/stream'

/** HTTP path exposing the raw subagent tree, for diagnosing a flat graph. */
const TREE_PATH = '/plugins/dsh-swarm/tree'

/** Idle keep-alive comment interval for open SSE streams. */
const HEARTBEAT_MS = 25_000

/**
 * No `Config` export: the loader requires a schemastery schema instance
 * (`.validate`), and this build-free bundle cannot import schemastery from the
 * archive. Defaults live here and the patch supplies no config.
 */
const DEFAULTS = {
  maxMembers: 12,
  maxPostChars: 16000,
  waitTimeoutMs: 120000,
}

/** Guidance shown to the coordinator while the swarm tools are available. */
const SWARM_POLICY = `A swarm is available in this session through the swarm, post_message, read_board and swarm_wait tools.

You are the coordinator: you assign work and judge results; you do not do the technical work yourself. Workers start from a clean context, so a brief is everything they receive — state what each one owns, what it must not touch, and what it cannot find out for itself, and what "done" looks like. Pass that brief to swarm add rather than adding a member and posting to it afterwards.

Before you split the work, check the request itself. Work from first principles: when the user names a cause or a fix, verify it is the cause and not a symptom. "Make @all stop misfiring" may hide "mentions must never be parsed out of quoted text". If a more fundamental problem is worth solving, say so and assign that instead. Separate what the user wants to achieve from how they proposed to achieve it: the goal goes in the brief, the proposed means is a hypothesis to test, and a constraint becomes a named prohibition rather than a vague preference.

Before you commit to a plan, assume your most reasonable plan is wrong. Argue the strongest case against it — the evidence, counterexample or edge case that would break it — then re-decide. Assign the plan that survived.

Assign work by posting a message that names the worker: "@parser take the lexer tests". A member wakes only for posts naming it (@name or @all), unless its wake mode is "anything". Posts are immutable and ordered by seq; refer to an earlier post by number (#4) instead of copying its text.

Loop: read the roster, hand work to idle members by name, swarm_wait for the next post, read_board, then judge. A member in state "waiting" is free capacity; "working" will only see a post when it finishes; "stopped" is revived by naming it; "killed" is gone. After a swarm_wait returns, always read_board. If every member is waiting or stopped and the work is unfinished, nobody is coming — the swarm is waiting on you.

Guard against the failures that look like success. A worker told to "make the tests pass" can pass them by skipping cases, loosening assertions or mocking the thing under test: require a baseline that cannot regress and name the specific shortcut that is forbidden. A worker will invent a command and blame the environment, so give it commands you have run yourself. A check that fails silently is worse than none, so have it demonstrated once failing before it is trusted. Never let the same failing check be retried more than three times without changing approach — report the blocker instead.

Keep write scopes disjoint: two members editing one file is the failure mode to design out, not to manage.`

/**
 * Per-role reasoning guidance, appended to a brief by `swarm add` unless the
 * caller wrote their own. Each role gets the one instruction that changes its
 * behaviour: implementers must trace second-order effects, verifiers must try
 * to falsify, researchers must derive the root cause. Sending all three to
 * everyone would flatten them into noise.
 */
const ROLE_GUIDANCE = {
  worker: `Do not stop at what this change does directly. Trace its second- and third-order effects: what else reads this code, how a user's behaviour changes, whether the system gets harder to reason about, and what it costs to maintain in six months. If a cheaper change reaches the same outcome, or if this one leaves a debt you would not accept, say so before you write it.`,

  verifier: `Your value is in falsification, not confirmation. After you believe the work is correct, assume you are wrong and go looking for what would prove it: a counterexample, an edge case, an input the author did not consider. Report what you actually executed and what it returned, never what you expect it to return. Do not fix anything yourself — report the problem to the author by name.`,

  coordinator: `Work from first principles. Do not accept the question's framing of the cause; derive the root cause from evidence and separate the symptom from the mechanism that produces it. If the real cause is somewhere else, say so instead of answering the question as asked.`,
}

/** Reasoning guidance for one role, or an empty string when there is none. */
function roleGuidance(role) {
  return ROLE_GUIDANCE[role] ?? ROLE_GUIDANCE.worker
}

/** Apply defaults to a partial config. */
function resolveConfig(config = {}) {
  return {
    maxMembers: Number(config.maxMembers ?? DEFAULTS.maxMembers),
    maxPostChars: Number(config.maxPostChars ?? DEFAULTS.maxPostChars),
    waitTimeoutMs: Number(config.waitTimeoutMs ?? DEFAULTS.waitTimeoutMs),
  }
}

/**
 * @param {any} ctx Cordis context.
 * @param {Partial<{ maxMembers: number, maxPostChars: number, waitTimeoutMs: number }>} config
 */
export function apply(ctx, config) {
  const resolved = resolveConfig(config)

  ctx.systemPrompt.section({
    name: 'swarm:policy',
    order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY'),
    text: SWARM_POLICY,
  })

  const runtime = new SwarmRuntime({ store: new SwarmStore(), ctx, config: resolved })
  runtime.guidanceFor = roleGuidance

  const disposeTools = registerSwarmTools(ctx, {
    config: resolved,
    swarmIdOf(agent) {
      return ctx.subagents.rootOf(agent).id
    },
    status: swarmId => runtime.status(swarmId),
    setTitle: (swarmId, title) => runtime.setTitle(swarmId, title),
    addMember: (swarmId, member) => runtime.addMember(swarmId, member),
    killMember: (swarmId, memberName) => runtime.killMember(swarmId, memberName),
    post: (swarmId, post) => runtime.post(swarmId, post),
    read: (swarmId, reader, since, limit) => runtime.read(swarmId, reader, since, limit),
    wait: (swarmId, member, since, timeoutMs, signal) => runtime.wait(swarmId, member, since, timeoutMs, signal),
    inheritFromFork: swarmId => runtime.inheritFromFork(swarmId),
  })
  ctx.effect(() => () => {
    for (const dispose of disposeTools) {
      try {
        dispose()
      } catch {
        // A failing disposer must not block the rest.
      }
    }
  }, 'dsh-swarm: tool disposers')

  /**
   * Inherit a forked parent's board before a read-only route projects it.
   *
   * A panel can be opened before the coordinator has called any swarm tool, so
   * the tool-level inheritance hook has not run yet; without this the panel
   * would show an empty board for a fork that is about to inherit 33 posts.
   *
   * Never throws and never rejects. Inheritance is an enhancement to a read,
   * not a precondition for it: a broken session log must degrade to the board
   * that already exists, not turn a working 200 into a 500.
   * @param {string} swarmId
   */
  const inheritForRoute = async swarmId => {
    try {
      await runtime.inheritFromFork(swarmId)
    } catch (error) {
      // Swallowed on purpose: see above. Logged so a silent failure is still
      // diagnosable from the host log.
      console.warn('[dsh-swarm] fork inheritance failed:', error instanceof Error ? error.message : error)
    }
  }

  // Read-only browser projection, polled by the panel.
  ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: SNAPSHOT_PATH,
      async handler(req, res) {
        const send = (status, payload) => {
          res.statusCode = status
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('cache-control', 'no-store')
          res.end(JSON.stringify(payload))
        }
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const since = Number(url.searchParams.get('since') ?? 0) || 0
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 200) || 200, 500)

          // A Session id is only a swarm id once that Session actually used the
          // swarm tools. Falling back to "some other swarm" would show one
          // Session's members under another Session's header, which is worse
          // than showing nothing.
          const requested = url.searchParams.get('swarm')
          const swarmId = requested
            ? (await runtime.hasSwarm(requested) ? requested : null)
            : await runtime.mostRecentSwarmId()

          if (!swarmId) {
            send(200, {
              swarmId: null,
              title: '',
              latestSeq: 0,
              posts: [],
              members: [],
              truncated: false,
            })
            return
          }
          await inheritForRoute(swarmId)
          send(200, await runtime.snapshot(swarmId, { since, limit }))
        } catch (error) {
          send(500, { error: error instanceof Error ? error.message : 'snapshot failed' })
        }
      },
  }), 'dsh-swarm: snapshot route')

  // Live push, so the panel does not have to poll to stay current.
  //
  // A web route handler owns its full response lifecycle, so it may hold the
  // response open: that is the supported way to serve SSE from this host. Every
  // connected browser gets one frame per new post, plus a comment heartbeat so
  // an idle connection is not dropped by an intermediary. Teardown ends each
  // stream explicitly; the host also force-closes lingering connections.
  ctx.effect(() => {
    const webServer = ctx.webServer

    /** @type {Set<import('node:http').ServerResponse>} */
    const clients = new Set()
    /** @type {Map<string, () => void>} swarmId -> unsubscribe */
    const subscriptions = new Map()
    let heartbeat

    const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

    const broadcast = (swarmId, payload) => {
      const text = frame('post', payload)
      for (const res of clients) {
        try {
          res.write(text)
        } catch {
          clients.delete(res)
        }
      }
    }

    const subscribe = (swarmId) => {
      if (subscriptions.has(swarmId)) return
      subscriptions.set(swarmId, runtime.onPost(swarmId, async seq => {
        try {
          const snapshot = await runtime.snapshot(swarmId, { since: Math.max(0, seq - 1), limit: 50 })
          broadcast(swarmId, snapshot)
        } catch {
          // A failed push must not break the stream; the next post retries.
        }
      }))
    }

    const disposer = webServer.register({
      kind: 'exact',
      path: STREAM_PATH,
      handler(req, res) {
        res.statusCode = 200
        res.setHeader('content-type', 'text/event-stream; charset=utf-8')
        res.setHeader('cache-control', 'no-cache, no-transform')
        res.setHeader('connection', 'keep-alive')
        // Disable proxy buffering where it is honoured.
        res.setHeader('x-accel-buffering', 'no')
        if (typeof res.flushHeaders === 'function') res.flushHeaders()

        clients.add(res)

        void (async () => {
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            const requested = url.searchParams.get('swarm')
            const swarmId = requested
              ? (await runtime.hasSwarm(requested) ? requested : null)
              : await runtime.mostRecentSwarmId()
            if (!swarmId) {
              res.write(frame('snapshot', {
                swarmId: null, title: '', latestSeq: 0, posts: [], members: [], truncated: false,
              }))
              return
            }
            subscribe(swarmId)
            await inheritForRoute(swarmId)
            res.write(frame('snapshot', await runtime.snapshot(swarmId, { since: 0, limit: 200 })))
          } catch (error) {
            res.write(frame('error', {
              error: error instanceof Error ? error.message : 'stream failed',
            }))
          }
        })()

        const close = () => {
          clients.delete(res)
        }
        req.on('close', close)
        req.on('error', close)
      },
    })

    heartbeat = setInterval(() => {
      for (const res of clients) {
        try {
          res.write(': ping\n\n')
        } catch {
          clients.delete(res)
        }
      }
    }, HEARTBEAT_MS)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()

    return () => {
      clearInterval(heartbeat)
      for (const res of clients) {
        try {
          res.end()
        } catch {
          // Already gone.
        }
      }
      clients.clear()
      for (const unsubscribe of subscriptions.values()) {
        try {
          unsubscribe()
        } catch {
          // A broken listener must not block teardown.
        }
      }
      subscriptions.clear()
      disposer()
    }
  }, 'dsh-swarm: stream route')

  // Diagnostic view of the live subagent tree. A flat graph has two very
  // different causes — no subagent service, or members with no children — and
  // this route makes the difference observable instead of guessed.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TREE_PATH,
    async handler(req, res) {
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const requested = url.searchParams.get('swarm')
        const swarmId = requested
          ? (await runtime.hasSwarm(requested) ? requested : null)
          : await runtime.mostRecentSwarmId()
        if (!swarmId) {
          res.statusCode = 200
          res.end(JSON.stringify({ swarmId: null, available: false, count: 0, rows: [] }))
          return
        }
        await inheritForRoute(swarmId)
        const described = await runtime.describeTree(swarmId)
        res.statusCode = 200
        res.end(JSON.stringify({ swarmId, ...described }))
      } catch (error) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'tree failed' }))
      }
    },
  }), 'dsh-swarm: tree route')
}
