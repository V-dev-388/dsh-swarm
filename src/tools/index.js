/**
 * The four swarm tools.
 *
 * This bundle is build-free and links into a profile that cannot resolve
 * `@deepseek-ai/dsh-tools` from disk, so instead of `defineTool` these are plain
 * `ToolDefinition` objects: `parameters` is an already-standard JSON Schema
 * (object root, `required` array) and `output` carries a schema plus a pure
 * renderer. Argument validation happens in `execute`, which is where the
 * registry would otherwise call `defineTool`'s compiled validator.
 *
 * Contract verified against `@deepseek-ai/dsh-tools/src/schema.ts`.
 */

/** Raised for caller mistakes the model can correct. */
export class SwarmError extends Error {
  /**
   * @param {string} code Stable machine-readable code.
   * @param {string} message Model-facing message.
   */
  constructor(code, message) {
    super(message)
    this.name = 'SwarmError'
    this.code = code
  }
}

/** Wrap a JSON Schema as the `output` declaration the registry expects. */
function outputOf(schema) {
  return {
    schema,
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  }
}

const POST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['seq', 'author', 'text', 'time', 'kind', 'mentions'],
  properties: {
    seq: { type: 'integer' },
    author: { type: 'string' },
    text: { type: 'string' },
    time: { type: 'integer' },
    kind: { type: 'string' },
    mentions: { type: 'array', items: { type: 'string' } },
    requestId: { type: 'string' },
  },
}

const MEMBER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'role', 'wakeMode', 'state', 'killed', 'lastReadSeq'],
  properties: {
    name: { type: 'string' },
    role: { type: 'string' },
    wakeMode: { type: 'string' },
    state: {
      type: 'string',
      enum: ['waiting', 'working', 'stopped', 'killed'],
      description:
        'waiting: parked on the board and free to take work; working: inside a turn, so it sees posts only when it finishes; '
        + 'stopped: no subagent is running under this name (a post naming it revives it); killed: gone for good.',
    },
    model: { type: 'string' },
    provider: { type: 'string' },
    sessionId: { type: 'string' },
    killed: { type: 'boolean' },
    lastReadSeq: { type: 'integer' },
  },
}

const STATUS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['swarmId', 'title', 'seq', 'members'],
  properties: {
    swarmId: { type: 'string' },
    title: { type: 'string' },
    seq: { type: 'integer' },
    createdAt: { type: 'integer' },
    members: { type: 'array', items: MEMBER_SCHEMA },
    inheritedFrom: {
      type: 'object',
      additionalProperties: false,
      required: ['swarmId', 'atSeq', 'atTime', 'posts'],
      description:
        'Present only for a swarm derived from a Session fork: the parent swarm this board was copied from, '
        + 'the parent-side seq the copy was cut at, that event\'s clock, how many posts actually came across, '
        + 'and whether the copy was made or refused.',
      properties: {
        swarmId: { type: 'string' },
        atSeq: { type: 'integer' },
        atTime: { type: 'integer' },
        posts: { type: 'integer' },
        // Optional on purpose: records written before this field existed are
        // still valid, and a required field here would fail them on read.
        // It disambiguates two states that both report `posts: 0` — a parent
        // board that was genuinely empty, and a copy refused because this
        // swarm had already posted on its own.
        reason: { type: 'string', enum: ['imported', 'board-not-empty'] },
      },
    },
    briefPost: {
      type: 'object',
      additionalProperties: false,
      required: ['seq', 'woken', 'unresolved', 'undelivered', 'duplicate'],
      description: 'Present only when "add" was given a brief: how that brief\'s post was delivered.',
      properties: {
        seq: { type: 'integer' },
        woken: { type: 'array', items: { type: 'string' } },
        unresolved: { type: 'array', items: { type: 'string' } },
        undelivered: { type: 'array', items: { type: 'string' } },
        duplicate: { type: 'boolean' },
      },
    },
  },
}

const POST_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['seq', 'woken', 'unresolved', 'undelivered', 'duplicate'],
  properties: {
    seq: { type: 'integer' },
    woken: { type: 'array', items: { type: 'string' } },
    unresolved: { type: 'array', items: { type: 'string' } },
    undelivered: {
      type: 'array',
      items: { type: 'string' },
      description: 'Members that should have woken (named, @all, or wake_mode "anything") but could not be reached: no session binding or delivery failed.',
    },
    duplicate: { type: 'boolean' },
  },
}

const BOARD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['posts', 'latestSeq', 'truncated'],
  properties: {
    posts: { type: 'array', items: POST_SCHEMA },
    latestSeq: { type: 'integer' },
    truncated: { type: 'boolean' },
  },
}

const WAIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reason', 'seq'],
  properties: {
    reason: { type: 'string' },
    seq: { type: 'integer' },
  },
}

/** Build a standard JSON Schema object root from a compact property table. */
function params(properties, required = []) {
  return { type: 'object', additionalProperties: false, required, properties }
}

/** Reject a value that is missing or of the wrong primitive type. */
function requireString(args, name) {
  const value = args[name]
  if (typeof value !== 'string' || value === '') {
    throw new SwarmError('INVALID_ARGS', `'${name}' must be a non-empty string`)
  }
  return value
}

/** Reject a value that is present but not an integer. */
function optionalInteger(args, name, fallback) {
  const value = args[name]
  if (value === undefined) return fallback
  if (!Number.isInteger(value)) throw new SwarmError('INVALID_ARGS', `'${name}' must be an integer`)
  return value
}

/** Resolve the calling Agent, or fail with a clear message. */
function callerOf(exec, toolName) {
  if (!exec || exec.agent === undefined) {
    throw new SwarmError('NO_AGENT', `${toolName} requires a calling Agent`)
  }
  return exec.agent
}

/**
 * Inherit a forked parent's board before a tool reads or writes this swarm.
 *
 * Runs on every tool because the coordinator's first call on a fresh fork can
 * be any of them — `read_board` and `swarm_wait` included, and a fork whose
 * first call is `swarm status` would otherwise report an empty roster with no
 * history behind it.
 *
 * Never throws. Inheritance is an enhancement to the call, not a precondition
 * for it: a failure here must leave the tool behaving exactly as it did before
 * the fork feature existed, so the error is logged and swallowed. The contract
 * on `inheritFromFork` is that it is idempotent and fast (an already-inherited
 * swarm returns through a cheap gate), so calling it unconditionally is safe.
 * @param {(swarmId: string) => Promise<object>} inheritFromFork
 * @param {string} swarmId
 */
async function inheritBeforeUse(inheritFromFork, swarmId) {
  try {
    await inheritFromFork(swarmId)
  } catch (error) {
    console.warn('[dsh-swarm] fork inheritance failed:', error instanceof Error ? error.message : error)
  }
}

/**
 * Register the swarm tools.
 * @param {any} ctx Cordis context carrying `tools` and `subagents`.
 * @param {{
 *   config: { maxMembers: number, maxPostChars: number, waitTimeoutMs: number },
 *   swarmIdOf(agent): string,
 *   status(swarmId): Promise<object>,
 *   setTitle(swarmId, title): Promise<object>,
 *   addMember(swarmId, member): Promise<object>,
 *   killMember(swarmId, name): Promise<object>,
 *   post(swarmId, post): Promise<object>,
 *   read(swarmId, reader, since, limit): Promise<object>,
 *   wait(swarmId, member, since, timeoutMs, signal): Promise<object>,
 *   inheritFromFork(swarmId): Promise<{ inherited: boolean, from?: string, posts?: number, atSeq?: number, reason?: string }>,
 * }} runtime
 * @returns {Array<() => void>} one disposer per registered tool
 */
export function registerSwarmTools(ctx, runtime) {
  const disposers = []
  const register = (definition) => {
    disposers.push(ctx.tools.register(definition))
  }

  // ── swarm ────────────────────────────────────────────────────────────────
  register({
    name: 'swarm',
    description:
      'Manage this session\'s swarm: read status, set the title, add or kill a member. '
      + 'A swarm is the set of subagents coordinating on one task through a shared message board. '
      + 'Members wake only for posts that name them, unless their wake mode is "anything".',
    parameters: params({
      action: {
        type: 'string',
        enum: ['status', 'title', 'add', 'kill'],
        description: 'status reads the roster; title names the swarm; add creates a member; kill marks one dead.',
      },
      title: { type: 'string', description: 'New swarm title. Required for action "title".' },
      name: { type: 'string', description: 'Member name, unique in the swarm. Required for "add" and "kill".' },
      brief: {
        type: 'string',
        description:
          'For "add": the worker\'s task, posted as "@<name> <brief>" and delivered as its first message, so it starts '
          + 'working immediately instead of waiting for a second post. State what it owns, what it must not touch, '
          + 'what it cannot find out for itself, and what "done" looks like — a worker starts from a clean context.',
      },
      role: { type: 'string', enum: ['coordinator', 'worker', 'verifier'], description: 'Member role for "add".' },
      wake_mode: {
        type: 'string',
        enum: ['mentions', 'anything'],
        description: 'For "add": mentions (default, wakes only when named) or anything (wakes for every post).',
      },
      model: { type: 'string', description: 'Model id the member runs on.' },
      provider: { type: 'string', description: 'LLM provider id for the member.' },
    }, ['action']),
    output: outputOf(STATUS_SCHEMA),
    async execute(args, exec) {
      const caller = callerOf(exec, 'swarm')
      const swarmId = runtime.swarmIdOf(caller)
      await inheritBeforeUse(runtime.inheritFromFork, swarmId)
      const action = requireString(args, 'action')
      switch (action) {
        case 'status':
          return runtime.status(swarmId)
        case 'title':
          await runtime.setTitle(swarmId, requireString(args, 'title'))
          return runtime.status(swarmId)
        case 'add': {
          const { post } = await runtime.addMember(swarmId, {
            name: requireString(args, 'name'),
            role: args.role ?? 'worker',
            wakeMode: args.wake_mode ?? 'mentions',
            provider: args.provider,
            model: args.model,
            brief: args.brief,
          })
          // The roster is the primary answer; a brief's delivery outcome is
          // reported separately so a worker that is not running yet is visible
          // instead of looking like a successful wake.
          const status = await runtime.status(swarmId)
          if (!post) return status
          return {
            ...status,
            briefPost: {
              seq: post.post.seq,
              woken: post.woken,
              unresolved: post.unresolved,
              undelivered: post.undelivered,
              duplicate: post.duplicate,
            },
          }
        }
        case 'kill': {
          const killed = await runtime.killMember(swarmId, requireString(args, 'name'))
          const status = await runtime.status(swarmId)
          // Report the stop honestly. A killed member whose subagent could not
          // be reached is still marked dead on the board, and saying only
          // "killed" would repeat the bug this call was fixed to remove: a red
          // dot over a worker that keeps running.
          return {
            ...status,
            interrupt: killed.interrupt,
            ...(killed.interrupt === 'sent'
              ? {}
              : {
                interruptNote: killed.interrupt === 'no-session'
                  ? 'This member never had a running subagent, so there was nothing to stop.'
                  : killed.interrupt === 'unavailable'
                    ? 'This host exposes no subagent interrupt; the member is marked killed but its subagent was not stopped.'
                    : 'DSH refused the interrupt (no live authority for this tree, or the target already finished). The member is marked killed; a subagent may still be running. DSH also keeps a stopped member resumable, so interrupt stops the current turn rather than deleting the member.',
              }),
          }
        }
        default:
          throw new SwarmError('UNKNOWN_ACTION', `unknown swarm action '${action}'`)
      }
    },
  })

  // ── post_message ─────────────────────────────────────────────────────────
  register({
    name: 'post_message',
    description:
      'Post to this swarm\'s shared board. This is how work is assigned: a post that names a member '
      + '(@name or @all) wakes it with the post body. Posts are immutable and ordered by seq. '
      + 'Refer to earlier posts by number (#4) instead of copying their text.',
    parameters: params({
      text: {
        type: 'string',
        description: 'Post body. Use @name to wake a member and @all to wake every live member.',
      },
      kind: { type: 'string', enum: ['post', 'brief'], description: 'post (default) or brief when assigning a task.' },
      request_id: {
        type: 'string',
        description: 'Idempotency key; repeating the same id returns the existing post instead of creating another.',
      },
    }, ['text']),
    output: outputOf(POST_RESULT_SCHEMA),
    async execute(args, exec) {
      const caller = callerOf(exec, 'post_message')
      const swarmId = runtime.swarmIdOf(caller)
      await inheritBeforeUse(runtime.inheritFromFork, swarmId)
      const author = ctx.subagents.namesOf(caller).self
      const result = await runtime.post(swarmId, {
        author,
        text: requireString(args, 'text'),
        kind: args.kind === 'brief' ? 'brief' : 'post',
        requestId: args.request_id,
      })
      return {
        seq: result.post.seq,
        woken: result.woken,
        unresolved: result.unresolved,
        undelivered: result.undelivered,
        duplicate: result.duplicate,
      }
    },
  })

  // ── read_board ───────────────────────────────────────────────────────────
  register({
    name: 'read_board',
    description:
      'Read board posts newer than a sequence number, oldest first. '
      + 'Use the returned latestSeq as the next "since" value.',
    parameters: params({
      since: { type: 'integer', description: 'Return only posts with a seq greater than this. Defaults to 0.' },
      limit: { type: 'integer', description: 'Maximum posts to return. Defaults to 50.' },
    }),
    output: outputOf(BOARD_SCHEMA),
    async execute(args, exec) {
      const caller = callerOf(exec, 'read_board')
      const swarmId = runtime.swarmIdOf(caller)
      await inheritBeforeUse(runtime.inheritFromFork, swarmId)
      const reader = ctx.subagents.namesOf(caller).self
      return runtime.read(
        swarmId,
        reader,
        optionalInteger(args, 'since', 0),
        optionalInteger(args, 'limit', 50),
      )
    },
  })

  // ── swarm_wait ───────────────────────────────────────────────────────────
  register({
    name: 'swarm_wait',
    description:
      'Park until a board post newer than "since" arrives, or until the timeout expires. '
      + 'Costs nothing while parked: it does not poll. Returns reason "post" with the new seq, '
      + 'or "timeout" when nothing arrived. Always follow a "post" result with read_board.',
    parameters: params({
      since: {
        type: 'integer',
        description: 'The last seq you have already seen; the wait ends on any post after it.',
      },
      timeout_ms: {
        type: 'integer',
        description: 'How long to wait before returning "timeout". Defaults to the plugin timeout.',
      },
    }, ['since']),
    output: outputOf(WAIT_SCHEMA),
    async execute(args, exec) {
      const caller = callerOf(exec, 'swarm_wait')
      const swarmId = runtime.swarmIdOf(caller)
      await inheritBeforeUse(runtime.inheritFromFork, swarmId)
      const member = ctx.subagents.namesOf(caller).self
      const since = optionalInteger(args, 'since', 0)
      const requested = optionalInteger(args, 'timeout_ms', runtime.config.waitTimeoutMs)
      const timeout = Math.min(Math.max(requested, 1000), 600_000)
      return runtime.wait(swarmId, member, since, timeout, exec.signal)
    },
  })

  return disposers
}
