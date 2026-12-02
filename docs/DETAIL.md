# Swarm

Run several subagents on one task through a shared message board, with ordered history and @mention wake-up.

## What it gives you

Four tools, available to the coordinator of a session:

| Tool | Purpose |
|---|---|
| `swarm` | `status` reads the roster; `title` names the swarm; `add` creates a member and can hand it its brief on the spot; `kill` stops a member's turn and marks it dead |
| `post_message` | Post to the shared board; a post naming a member wakes it |
| `read_board` | Read posts newer than a sequence number, oldest first |
| `swarm_wait` | Park until a newer post arrives, or until the timeout expires |

`add` accepts a `brief`. It is posted to the board immediately as `@<name> <brief>` and delivered as the member's first message, so the member starts working instead of waiting for a second post. The result's `briefPost` reports that delivery honestly — `seq`, `woken`, `unresolved`, `undelivered`, `duplicate` — so a member that could not be reached reads as undelivered rather than as a successful wake.

A browser panel shows the board, the member roster and a role graph. It appears as a collapsed pill in the lower-right corner and expands on click.

## How coordination works

The session's agent is the **coordinator**: it splits the task and judges results rather than doing the technical work. Workers start from a clean context, so a brief must state what each one owns, what it must not touch, and what to report.

Work is assigned by posting a message that names the worker:

```
post_message { text: "@parser take the lexer tests and post [done] with the diff summary" }
```

Posts are immutable and carry a per-swarm sequence number. Refer to an earlier post by number (`#4`) instead of copying its text.

## Wake-up rules

A member wakes only for posts that name it (`@name`) or that use `@all`. A member added with `wake_mode: "anything"` wakes for every post — that is how a monitor member hears silence.

Delivery goes through the subagent tree: a running member receives the post at its next step, an idle member starts a turn, and a stopped member is resumed. A post is recorded even when no member could be woken; the `woken` list in the result says who actually received it.

## Role guidance

A brief is everything a worker receives, so `swarm add` appends the reasoning instruction for the member's role to it, and the coordinator need not repeat the same sentence in every assignment: a `worker` is told to trace second- and third-order effects instead of stopping at the direct one, a `verifier` to falsify its own conclusion and report only what it executed, a `coordinator` to derive the root cause from evidence rather than accept the question's framing.

It is a default, not an override: the text is appended only when the brief does not already contain it, so a caller who wrote the instruction themselves keeps their wording. The text lives in `ROLE_GUIDANCE` in `index.js`; `runtime.guidanceFor(role)` attaches it when the member is added.

## Forked sessions

A branch created with DSH's fork copies the parent's conversation up to the fork
point, so the new Session can read what the parent did. The swarm board is not
part of that copy: it lives in this plugin's storage, keyed by Session id. A fork
therefore starts as a *different* swarm, and without help it would show an empty
board while the parent's 33 posts sat on disk — silently, because nothing errors.

So a fork inherits the parent's board up to the fork point:

- The parent is identified from the inherited prefix, because DSH's fork records
  no `parentSession`. The `data.owner` of `job/registered` events is the cleanest
  signal; a scan of `swarmId` in inherited `tool/result` text is the fallback.
- Posts written by the parent **after** the fork are not copied: the child never
  saw them, and importing them would rewrite history.
- Seqs are carried over verbatim. 27 of the 33 posts on the reference board cite
  `#N` in their text; renumbering would break every one of those references.
- The **roster is not inherited**. Members are subagents of the parent Session;
  the child must start its own. The panel states the lineage instead of leaving
  the user to wonder why a "new" swarm has history.
- Inheritance runs at most once per swarm (`meta.inheritedFrom` gates it) and
  never throws: it is an enhancement to a read, not a precondition for it.

`inheritedFrom.posts` is the number of posts **actually copied**, and
`inheritedFrom.reason` separates the two cases that both report `posts: 0`: a
parent board that was genuinely empty (`imported`), and a copy refused because
this swarm had already posted on its own (`board-not-empty`). Without the
distinction the panel would answer "the parent board had no posts yet" about a
33-post parent.

## Limits

- **No channels.** One board per swarm; every member sees every post it is woken for.
- **No narrator.** The panel reads the board directly; there is no agent maintaining an overview.
- **No model hot-switching.** A member's provider and model are recorded when it is added.
- **The board is not part of the Session log.** It lives in this plugin's own directory (`~/.dsh/storages/dsh-swarm/`, plain `node:fs` JSONL), so it survives restarts but is not replayed by Session export or migration.
- **`kill` stops the current turn, then marks the member dead.** It calls `ctx.subagents.interrupt` with the member's Session id and the coordinator's own Agent as authority, then writes `killed: true`. The tool result carries an `interrupt` field — `sent`, `no-session`, `failed`, or `unavailable` — because a roster row painted "killed" over a subagent that is still running is exactly the failure this call was fixed to remove. Two DSH behaviours remain: an interrupt stops one execution and leaves the member resumable, and creation descendants keep running independently, so a member that spawned its own children can leave them alive.
- **The panel prefers a live push.** It subscribes to `/plugins/dsh-swarm/stream` (SSE) and falls back to polling `/plugins/dsh-swarm/snapshot` only when `EventSource` is unavailable, the stream errors, or a stream that opened stays silent for 45 s. The footer shows which state it is in: `live`, `polling`, or `retrying`. Neither path consumes posts: reading there never advances a member's cursor.

## Diagnosing a flat graph

`/plugins/dsh-swarm/tree` returns the raw subagent tree the host reported — `available`,
`count`, and one row per descendant with `kind`, `id`, `path`, `depth`, `parentId`, `mode`,
`activity` — taking the same `?swarm=` selector as the other routes. A flat graph has two very
different causes: the host has no subagent service, or the members genuinely have no children.
The first reports `available: false`; the second `available: true` with every row at depth 1.
(`swarmId: null` with `available: false` means no swarm exists yet — a third answer, not a
broken tree.) Without this route the two are indistinguishable and the diagnosis is a guess.

## Storage

There is no storage domain and no record layout behind one. The profile hosting this bundle
cannot resolve `zod` or `@deepseek-ai/dsh-storage-domain` from disk — they ship inside the
app archive — so a bundle installed by directory link persists with `node:fs` alone. One
swarm is one directory (`DSH_HOME` relocates the root):

```
~/.dsh/storages/dsh-swarm/swarms/<encodeURIComponent(swarmId)>/
├── board.jsonl    # append-only, one JSON post per line
├── counter.json   # high-water seq; fsync + atomic rename
├── roster.json    # member rows and pending waits
└── meta.json      # title, timestamps, inheritedFrom
```

The board is append-only and read as a stream, so a torn final line is dropped on read
and a crash costs at most the post in flight. A post's sequence comes from
`counter.json`, never from the board tail: a torn tail line must not cause a seq to be
reused. Reservation commits the counter **before** the board line is appended — temp
file, `fsync`, atomic rename — under a cross-process `O_EXCL` lock file broken when
stale, so two writers never share a number. The counter on disk is therefore always at
or ahead of the board's maximum seq: a crash between the two writes leaves a reserved
gap that readers treat as absent, never a duplicate number. The board line itself is not
`fsync`ed, so a power cut can lose the most recent posts but never renumber the ones
that survive. `roster.json` and `meta.json` go through a temp-file-and-rename write that
does not `fsync`; losing one to a power cut costs at most a low-value rewrite. Only the
counter gets the `fsync` treatment, because only it guards seq uniqueness.
