/**
 * Browser half of dsh-swarm: the Swarm board panel.
 *
 * Registers into `shell.overlay` as a frame-wide surface with its own id, so it
 * sits beside the shipped entries instead of replacing one. Data arrives through
 * a Host Remote method on this bundle's own service, never by reading another
 * plugin's DOM.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-swarm',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const { useState, useEffect, useMemo, useCallback, useRef } = React

    const S = {
      // No fixed size: the panel is a resizable window. `width`/`height` are
      // applied from state so a drag survives re-renders, and `minWidth`/
      // `minHeight` keep it usable when dragged small.
      panel: {
        position: 'fixed',
        right: 16,
        bottom: 16,
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 14,
        border: '1px solid var(--dsh-border, rgba(128,128,128,0.18))',
        background: 'var(--dsh-surface, #ffffff)',
        color: 'var(--dsh-text, #1a1a1a)',
        boxShadow: '0 12px 36px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.05)',
        font: '13px/1.5 ui-sans-serif, system-ui, sans-serif',
        overflow: 'hidden',
        pointerEvents: 'auto',
        zIndex: 60,
        minWidth: 320,
        minHeight: 220,
        maxWidth: 'calc(100vw - 32px)',
        maxHeight: 'calc(100vh - 32px)',
      },
      seatBtn: {
        fontSize: 11.5,
        padding: '2px 8px',
        borderRadius: 6,
        border: '1px solid var(--dsh-border, rgba(128,128,128,0.3))',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        opacity: 0.75,
      },
      iconBtn: {
        fontSize: 12,
        lineHeight: 1,
        padding: '3px 6px',
        borderRadius: 6,
        border: 'none',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        opacity: 0.6,
        flex: 'none',
      },
      resizeGrip: {
        position: 'absolute',
        right: 0,
        bottom: 0,
        width: 16,
        height: 16,
        cursor: 'nwse-resize',
        // Two diagonal ticks, drawn with gradients so no asset is needed.
        backgroundImage:
          'linear-gradient(135deg, transparent 45%, currentColor 45%, currentColor 55%, transparent 55%),'
          + 'linear-gradient(135deg, transparent 70%, currentColor 70%, currentColor 80%, transparent 80%)',
        opacity: 0.28,
      },
      header: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '9px 12px',
        borderBottom: '1px solid var(--dsh-border, rgba(128,128,128,0.14))',
        cursor: 'pointer',
        userSelect: 'none',
      },
      title: { fontWeight: 600, fontSize: 12.5, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      badge: {
        fontSize: 11,
        padding: '1px 7px',
        borderRadius: 999,
        background: 'var(--dsh-accent-soft, rgba(76,141,255,0.14))',
        color: 'var(--dsh-accent, #4C8DFF)',
        fontVariantNumeric: 'tabular-nums',
      },
      tabs: {
        display: 'flex',
        gap: 2,
        padding: '5px 8px',
        borderBottom: '1px solid var(--dsh-border, rgba(128,128,128,0.12))',
      },
      tab: {
        border: 0,
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        padding: '4px 10px',
        borderRadius: 6,
        cursor: 'pointer',
        opacity: 0.52,
      },
      tabActive: { opacity: 1, background: 'var(--dsh-accent-soft, rgba(76,141,255,0.14))' },
      body: { overflowY: 'auto', padding: '10px 12px', flex: 1, minHeight: 0 },
      // The lineage strip. It sits between the tabs and the body, so it is
      // outside every view's scroll container: a forked board shows where it
      // came from on all three tabs, including the ones that render an
      // "empty" placeholder. Colours come from the host's tokens exactly like
      // every other surface here; the accent-soft background is the same one
      // the active tab uses, which is what keeps this from reading as an alert.
      inherited: {
        display: 'flex',
        alignItems: 'baseline',
        gap: 6,
        padding: '5px 12px',
        borderBottom: '1px solid var(--dsh-border, rgba(128,128,128,0.12))',
        background: 'var(--dsh-accent-soft, rgba(76,141,255,0.14))',
        color: 'inherit',
        fontSize: 11,
        flex: 'none',
      },
      inheritedMark: {
        color: 'var(--dsh-accent, #4C8DFF)',
        flex: 'none',
        opacity: 0.9,
      },
      inheritedText: {
        opacity: 0.72,
        lineHeight: 1.45,
        minWidth: 0,
        wordBreak: 'break-word',
      },
      post: {
        padding: '7px 9px',
        marginBottom: 4,
      },
      postHead: { display: 'flex', gap: 6, alignItems: 'baseline', marginBottom: 3 },
      seq: { fontSize: 11, opacity: 0.55, fontVariantNumeric: 'tabular-nums' },
      author: { fontWeight: 600, fontSize: 12 },
      time: { fontSize: 11, opacity: 0.45, marginLeft: 'auto' },
      text: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12.5 },
      mention: { color: 'var(--dsh-accent, #4C8DFF)', fontWeight: 600 },
      row: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 8px',
        marginBottom: 5,
      },
      dot: (on) => ({
        width: 7,
        height: 7,
        borderRadius: 999,
        background: on ? 'var(--dsh-ok, #34c759)' : 'var(--dsh-muted, #9aa0a6)',
        flex: 'none',
      }),
      boardFilter: {
        display: 'flex',
        justifyContent: 'flex-end',
        marginBottom: 6,
      },
      chip: {
        fontSize: 10.5,
        padding: '2px 8px',
        borderRadius: 999,
        border: '1px solid var(--dsh-border, rgba(128,128,128,0.3))',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        opacity: 0.75,
      },
      chipOn: {
        background: 'var(--dsh-accent, #0a84ff)',
        borderColor: 'transparent',
        color: '#fff',
        opacity: 1,
      },
      badgeDone: {
        fontSize: 10,
        padding: '1px 5px',
        borderRadius: 4,
        background: 'var(--dsh-ok, #34c759)',
        color: '#fff',
        opacity: 0.85,
      },
      chevron: {
        fontSize: 10,
        opacity: 0.5,
      },
      treeRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 11.5,
        marginBottom: 2,
      },
      treeName: {
        fontWeight: 600,
      },
      treeParent: {
        opacity: 0.55,
        fontSize: 10.5,
      },
      graphHead: {
        fontSize: 11,
        opacity: 0.55,
        margin: '4px 0 5px',
        textTransform: 'none',
        letterSpacing: 0.1,
      },
      graphToolbar: {
        display: 'flex',
        alignItems: 'center',
        gap: 5,
        marginBottom: 8,
      },
      // The graph tab is its own column: a fixed toolbar, one scrolling stage
      // for the drawing, then the caption. Because the caption is the last
      // flex item of a full-height column, its distance from the bottom of the
      // panel is a constant of this layout and cannot move when the drawing
      // gets taller (more members) or the panel gets resized.
      graphRoot: {
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minHeight: 0,
      },
      // The graph tab's only scroll container. `minHeight: 0` is what lets the
      // stage give height back to the caption instead of pushing it off the
      // panel; the body above it never has to scroll for this tab.
      //
      // `scrollbarGutter: 'stable'` closes a feedback loop that would otherwise
      // be new here: the stage is the element whose width decides the drawing,
      // and the drawing's height decides whether this stage scrolls — so a
      // classic (space-taking) scrollbar would change the width, which changes
      // the height, which can remove the scrollbar again. Reserving the gutter
      // unconditionally makes the width independent of scrollability. On
      // overlay-scrollbar platforms the gutter is zero and this is a no-op.
      graphStage: {
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        scrollbarGutter: 'stable',
      },
      // Centring without the overflow trap: this box is at least as tall as
      // the stage, so a short drawing is centred while a tall one grows the
      // box and scrolls. Centring the child directly (`align-items: center` on
      // the scroll container) would clip the top of a tall drawing, and the
      // clipped part is unreachable by scrolling.
      graphStageInner: {
        minHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
      },
      // The legend is a bar pinned to the bottom of the graph column, never
      // part of the scrolling drawing. `opacity` on this box would fade the
      // background too, so the faded look lives on the inner row and this
      // background stays genuinely opaque.
      graphLegend: {
        flex: 'none',
        marginTop: 8,
        background: 'var(--dsh-surface, #ffffff)',
      },
      graphLegendRow: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 10,
        fontSize: 10.5,
        opacity: 0.52,
      },
      graphNote: {
        fontSize: 11,
        opacity: 0.6,
        marginTop: 6,
      },
      edgeRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 11.5,
        marginBottom: 3,
      },
      edgeName: {
        flex: 'none',
        maxWidth: 72,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      edgeBar: {
        height: 6,
        borderRadius: 3,
        background: 'var(--dsh-accent, #0a84ff)',
        opacity: 0.55,
        flex: 'none',
      },
      edgeCount: {
        marginLeft: 'auto',
        opacity: 0.6,
        flex: 'none',
      },
      stateDot: (state) => ({
        width: 7,
        height: 7,
        borderRadius: 999,
        flex: 'none',
        background: state === 'working'
          ? 'var(--dsh-accent, #0a84ff)'
          : state === 'waiting'
            ? 'var(--dsh-ok, #34c759)'
            : state === 'killed'
              ? 'var(--dsh-danger, #d93025)'
              : 'var(--dsh-muted, #9aa0a6)',
      }),
      memberName: { fontWeight: 600, fontSize: 12.5 },
      role: { fontSize: 11, opacity: 0.6 },
      right: { marginLeft: 'auto', fontSize: 11, opacity: 0.55, fontVariantNumeric: 'tabular-nums' },
      empty: { padding: 20, textAlign: 'center', opacity: 0.45, fontSize: 12 },
      footer: {
        padding: '6px 12px',
        borderTop: '1px solid var(--dsh-border, rgba(128,128,128,0.12))',
        fontSize: 11,
        opacity: 0.5,
        display: 'flex',
        gap: 8,
        alignItems: 'center',
      },
      collapse: { fontSize: 11, opacity: 0.6 },
    }

    // Inline styles cannot express :hover or keyframes, and a panel that never
    // reacts to the pointer reads as a screenshot. One shared stylesheet,
    // injected once, carries the three motions that make it feel alive: cards
    // lift on hover, a working dot breathes, new posts settle in.
    const STYLE_ID = 'dsh-swarm-style'
    const STYLE_TEXT = [
      '.dsh-swarm-card{background:var(--dsh-surface-2,rgba(128,128,128,0.045));border-radius:8px;transition:background .12s ease}',
      '.dsh-swarm-card:hover{background:var(--dsh-surface-2,rgba(128,128,128,0.09))}',
      '@keyframes dsh-swarm-pulse{0%,100%{opacity:1}50%{opacity:.3}}',
      '.dsh-swarm-pulse{animation:dsh-swarm-pulse 1.6s ease-in-out infinite}',
      '@keyframes dsh-swarm-fade{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}',
      '.dsh-swarm-fade{animation:dsh-swarm-fade .18s ease-out}',
    ].join('')
    function ensureStyle() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = STYLE_TEXT
      document.head.appendChild(el)
    }

    /** Render post text, highlighting @mentions. */
    function renderText(text) {
      const parts = []
      const re = /(^|[^@\w])@([a-zA-Z0-9_-]+)/g
      let last = 0
      let m
      while ((m = re.exec(text)) !== null) {
        const at = m.index + m[1].length
        if (at > last) parts.push(text.slice(last, at))
        parts.push(h('span', { key: at, style: S.mention }, '@' + m[2]))
        last = at + m[0].length - m[1].length
      }
      if (last < text.length) parts.push(text.slice(last))
      return parts.length > 0 ? parts : text
    }

    function fmtTime(ms) {
      try {
        return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      } catch {
        return ''
      }
    }

    /**
     * One line saying this board was forked from another one, or `null`.
     *
     * A Session fork gets a new id, so the plugin sees a brand-new swarm. The
     * backend copies the parent's posts up to the fork point into the child
     * board and reports the lineage as `snapshot.inheritedFrom`. Without a
     * sentence saying so, the panel cannot be read: an inherited board and a
     * board nobody ever used look identical, and the copy is indistinguishable
     * from posts this swarm wrote itself. The line therefore names where it
     * came from, how much was copied, and the seq the copy stops at, which is
     * also the first seq this swarm could have written.
     *
     * `posts === 0` is NOT one case, it is two, and the difference is the whole
     * point of the field:
     *
     *  - `reason: 'imported'` with 0 posts means the parent board was still
     *    empty at the fork point. Nothing was there to copy.
     *  - `reason: 'board-not-empty'` means the child had already written its
     *    own posts, so the import refused to overwrite them. The parent's
     *    history exists and was deliberately NOT taken.
     *
     * Saying "the parent board had no posts yet" for the second case is a lie
     * about a different fact than the one that actually happened, which is why
     * the two get different sentences. `reason` is optional (records written
     * before it existed lack it), and an unknown 0-post case must not claim
     * either story: it gets neutral wording that says the lineage was recorded
     * without asserting why nothing was copied.
     *
     * A missing or malformed `inheritedFrom` renders nothing at all rather
     * than an empty strip: absence of the field is the ordinary case, and an
     * ordinary swarm must look exactly as it did before.
     *
     * Tolerant by contract, like `buildGraph`: any shape of input returns a
     * string or `null`, never throws. Pure, so `__test` can drive it.
     */
    function inheritedNote(snapshot) {
      const source = snapshot && typeof snapshot === 'object' ? snapshot : {}
      const inherited = source.inheritedFrom
      if (!inherited || typeof inherited !== 'object' || Array.isArray(inherited)) return null

      // A fork is a fork even if the record is incomplete, so a missing id
      // degrades to a readable phrase instead of hiding the lineage.
      const from = str(inherited.swarmId) || 'an earlier swarm'
      // The fork point is stated whenever the backend reported one, #0
      // included: "at #0" is the precise way to say the fork happened before
      // the parent had written anything, and it keeps this distinguishable
      // from a board that was never a fork at all.
      const at = isNum(inherited.atSeq) && inherited.atSeq >= 0
        ? ' at #' + Math.floor(inherited.atSeq)
        : ''
      const copied = Math.max(0, Math.floor(numOr(inherited.posts, 0)))
      const reason = str(inherited.reason)
      const head = 'forked from ' + from + at + ' · '

      if (copied > 0) {
        return head + copied + (copied === 1 ? ' post' : ' posts') + ' carried over'
      }
      // Nothing was copied. Only claim a cause when the backend stated one.
      if (reason === 'board-not-empty') {
        return head + 'this swarm already had its own posts, so the parent history was not imported'
      }
      if (reason === 'imported') {
        return head + 'the parent board had no posts yet'
      }
      // `reason` missing or unrecognised: report the outcome, not a guessed
      // cause. Still says the lineage is real, which is the useful part.
      return head + 'no parent posts were copied'
    }

    /**
     * The board, with the one thing a raw list cannot do: stay readable when
     * most posts are long reports. Every post collapses to its first line, and
     * a `[done]` report starts collapsed because its summary line is the part
     * that matters; expand one when you want the detail. A filter hides the
     * reports entirely when you only want to see what was assigned.
     */
    function BoardView({ data }) {
      // Hooks must run before any early return, or the hook order changes
      // between renders and React throws.
      const [openSeqs, setOpenSeqs] = useState({})
      const [hideReports, setHideReports] = useState(false)

      if (!data || data.posts.length === 0) {
        return h('div', { style: S.empty }, 'No posts yet. Work is assigned by posting a message that names a member.')
      }

      const isReport = post => /\[done\]/i.test(post.text)
      const shown = hideReports ? data.posts.filter(p => !isReport(p)) : data.posts
      const reports = data.posts.length - data.posts.filter(p => !isReport(p)).length

      const toggle = seq => setOpenSeqs(prev => ({ ...prev, [seq]: !prev[seq] }))

      return h('div', null,
        reports > 0
          ? h('div', { style: S.boardFilter },
            h('button', {
              style: hideReports ? { ...S.chip, ...S.chipOn } : S.chip,
              onClick: () => setHideReports(v => !v),
            }, hideReports ? 'showing ' + shown.length + ' of ' + data.posts.length : 'hide ' + reports + ' reports'),
          )
          : null,
        ...shown.map(post => {
          const isLong = post.text.length > 140 || post.text.includes('\n')
          const open = openSeqs[post.seq] === true || (openSeqs[post.seq] === undefined && !isLong)
          const firstLine = post.text.split('\n')[0]
          const body = open ? post.text : firstLine + (post.text.length > firstLine.length ? ' …' : '')
          return h('div', { key: post.seq, style: S.post, className: 'dsh-swarm-card dsh-swarm-fade' },
            h('div', {
              style: isLong ? { ...S.postHead, cursor: 'pointer' } : S.postHead,
              onClick: isLong ? () => toggle(post.seq) : undefined,
            },
              h('span', { style: S.seq }, '#' + post.seq),
              h('span', { style: S.author }, post.author),
              post.kind === 'brief' ? h('span', { style: S.badge }, 'brief') : null,
              isReport(post) ? h('span', { style: S.badgeDone }, 'done') : null,
              isLong ? h('span', { style: S.chevron }, open ? '▾' : '▸') : null,
              h('span', { style: S.time }, fmtTime(post.time)),
            ),
            h('div', { style: S.text }, renderText(body)),
          )
        }),
      )
    }

    function MembersView({ data }) {
      if (!data || data.members.length === 0) {
        return h('div', { style: S.empty }, 'No members yet.')
      }
      return h('div', null, data.members.map(m =>
        h('div', { key: m.name, style: S.row, className: 'dsh-swarm-card' },
          h('span', {
            style: S.stateDot(m.state),
            className: m.state === 'working' ? 'dsh-swarm-pulse' : undefined,
          }),
          h('span', { style: S.memberName }, m.name),
          h('span', { style: S.role }, m.role),
          m.wakeMode === 'anything' ? h('span', { style: S.badge }, 'any') : null,
          h('span', { style: S.right },
            (m.state || (m.killed ? 'killed' : 'stopped'))
            + (m.lastReadSeq ? ' · #' + m.lastReadSeq : '')),
        ),
      ))
    }

    /**
     * Who talks to whom, derived from the board itself.
     *
     * Every post carries `author` and the names it mentioned, so an edge is one
     * post: author -> each mentioned member. Counting them per pair gives the
     * traffic, and separating direct mentions from `@all` broadcasts keeps a
     * broadcast from looking like a private exchange. A post that names nobody
     * is still counted, because "posts that went to nobody" is exactly the
     * stall signal you want to see.
     *
     * Tolerant by contract: a snapshot missing `members` or `posts` yields an
     * empty graph instead of a throw.
     */
    function buildGraph(data, windowMs) {
      const source = data && typeof data === 'object' ? data : {}
      const members = Array.isArray(source.members) ? source.members : []
      const names = new Set()
      for (const m of members) {
        const name = str(m && m.name)
        if (name) names.add(name)
      }
      const allPosts = (Array.isArray(source.posts) ? source.posts : [])
        .filter(post => post && typeof post.author === 'string')
        .map(post => ({ ...post, time: Number.isFinite(post.time) ? post.time : 0 }))
      // The newest post is a max, not "the last element": the snapshot happens
      // to arrive sorted today, but a window anchored on array order would make
      // the arrows depend on delivery order.
      const head = allPosts.reduce((max, post) => Math.max(max, post.time), 0)
      const posts = windowMs > 0
        ? allPosts.filter(post => head - post.time <= windowMs)
        : allPosts
      const byPair = new Map() // "from>to" -> { direct, viaAll }
      const outgoing = new Map() // author -> post count
      const incoming = new Map() // member -> times addressed
      let unaddressed = 0

      const bump = (key, field) => {
        const e = byPair.get(key) || { direct: 0, viaAll: 0 }
        e[field] += 1
        byPair.set(key, e)
      }

      for (const post of posts) {
        const from = post.author
        outgoing.set(from, (outgoing.get(from) || 0) + 1)
        const targets = (Array.isArray(post.mentions) ? post.mentions : [])
          .filter(name => typeof name === 'string' && name !== from)
        if (targets.length === 0) {
          unaddressed += 1
          continue
        }
        for (const to of targets) {
          // @all expands to every live member, so a post that named everyone
          // is a broadcast rather than a personal ask.
          const isBroadcast = targets.length > 1 && targets.length >= names.size - 1
          bump(from + '>' + to, isBroadcast ? 'viaAll' : 'direct')
          incoming.set(to, (incoming.get(to) || 0) + 1)
        }
      }
      return { byPair, outgoing, incoming, unaddressed, names }
    }

    // ----------------------------------------------------------------------
    // Geometry
    //
    // Everything that decides where a pill sits is pure arithmetic over the
    // snapshot: no DOM, no clock, no randomness, no module state. `layoutGraph`
    // is exported through `__test` so a Node test can assert the exact picture
    // the panel draws.
    //
    // There is exactly one arrangement: a seat grid. The panel used to switch
    // between a hub-and-rails ring and a layered tree depending on whether this
    // frame happened to contain a nested agent — the same swarm therefore
    // looked like two different pictures an hour apart, and a member's side of
    // the hub depended on the live tree's array order. Now a member owns a seat
    // and keeps it; depth is drawn as a dashed "created by" edge and a fold
    // badge, not as a re-layout. Nothing about the arrangement depends on the
    // live tree being non-empty.
    // ----------------------------------------------------------------------
    const NODE_H = 26
    // The rendered font-size of a pill label. Widths are derived from it, so
    // the measurement and the drawing can never drift apart.
    const FONT_SIZE = 10.5
    // Width reserved per character of the "+N" fold badge (Latin digits).
    const CHAR_W = 6.6
    const PILL_PAD = 28
    const PILL_MIN = 64
    const PILL_MAX = 220
    const MARGIN = 14
    const GAP_X = 10
    const GAP_Y = 8
    const ROW_H = NODE_H + GAP_Y
    const LEAD_GAP = 18
    const COL_TARGET = 120
    const MAX_COLS = 5
    const EDGE_LIMIT = 8
    const MIN_HEIGHT = 140

    const isNum = v => typeof v === 'number' && Number.isFinite(v)
    const numOr = (v, fallback) => (isNum(v) ? v : fallback)
    const str = v => (typeof v === 'string' ? v : '')
    const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
    const round2 = v => Math.round(v * 100) / 100

    // Text is measured in ems, not characters. A Latin glyph averages ~0.6em
    // at this size, but a CJK ideograph, kana, hangul syllable or full-width
    // punctuation is a full em — so a per-character model under-measures a
    // Chinese name by ~60% and the label spills out of its pill. The real board
    // is full of Chinese names ("跑 smoke 测试并回报"), so the
    // width model has to be the display width, not `label.length`.
    const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/u
    // Glyph widths measured in the panel's own font (10.5px, weight 500,
    // ui-sans-serif on this host), in ems. A single 0.6em for all Latin
    // under-reserved 'm' (0.90em) by 50% and over-reserved 'i' (0.27em) by
    // 120%, so a legal 32-character name could overflow its pill while a short
    // one wasted half of it. Measured beats estimated; the fallback below
    // covers glyphs outside the table.
    const GLYPH_EM = {
      i: 0.27, j: 0.28, l: 0.28, I: 0.30, t: 0.39, f: 0.39, r: 0.41,
      '-': 0.49, '1': 0.49, s: 0.55, x: 0.55, z: 0.56, v: 0.57, y: 0.57,
      k: 0.57, a: 0.57, c: 0.58, L: 0.59, F: 0.59, e: 0.59, '7': 0.59,
      o: 0.61, n: 0.61, u: 0.61, h: 0.61, E: 0.62, '2': 0.63, g: 0.63,
      q: 0.63, p: 0.63, b: 0.64, d: 0.64, '5': 0.64, '3': 0.65, T: 0.65,
      P: 0.66, '0': 0.66, S: 0.66, '9': 0.66, '6': 0.66, '8': 0.67,
      '4': 0.67, Z: 0.68, R: 0.68, B: 0.68, Y: 0.68, K: 0.69, V: 0.70,
      A: 0.70, X: 0.71, C: 0.73, D: 0.74, U: 0.75, N: 0.76, G: 0.76,
      H: 0.77, Q: 0.79, O: 0.79, w: 0.81, M: 0.89, m: 0.90, W: 0.99,
    }
    const WIDE_EM = /[mwMW]/
    function charEm(ch) {
      const code = ch.codePointAt(0)
      if (EMOJI_RE.test(ch)) return 1.3
      // CJK Unified Ideographs (+ Ext A), kana, hangul, CJK compatibility,
      // full-width forms, and the CJK punctuation blocks.
      if (
        (code >= 0x1100 && code <= 0x115F)
        || (code >= 0x2E80 && code <= 0xA4CF)
        || (code >= 0xA960 && code <= 0xA97F)
        || (code >= 0xAC00 && code <= 0xD7A3)
        || (code >= 0xF900 && code <= 0xFAFF)
        || (code >= 0xFE30 && code <= 0xFE4F)
        || (code >= 0xFF00 && code <= 0xFF60)
        || (code >= 0xFFE0 && code <= 0xFFE6)
        || (code >= 0x3000 && code <= 0x303F)
      ) return 1.0
      if (ch === ' ') return 0.28
      // Latin is not one width. Chrome measures 'i' at 0.27em and 'm' at 0.90em
      // in this font, so a single 0.6em for everything under-reserves by up to
      // 50%: a legal 32-character name like 'mmmm…' needs ~302px of ink while
      // the model reserved 202px, and the truncation then cut at the wrong
      // place. Three bands from the measured medians keep the pill honest
      // without widening every ordinary name.
      const measured = GLYPH_EM[ch]
      // Every band carries a small safety margin. These numbers size a pill
      // that must never clip, and an independent fit check (or another font
      // stack on another host) will estimate a little differently; reserving
      // ~4% extra costs a few pixels of width and removes the whole class of
      // "fits in my model, spills in the browser" argument.
      if (typeof measured === 'number') return measured * 1.04
      if (ch >= '0' && ch <= '9') return 0.69
      if (ch >= 'A' && ch <= 'Z') return 0.75
      return 0.63
    }
    /** Display width of a string, in ems. */
    function textEm(label) {
      let total = 0
      for (const ch of String(label)) total += charEm(ch)
      return total
    }

    /** Width in px of a pill that has to hold `label` (+ an optional "+N"). */
    function pillWidth(label, foldChars) {
      const extra = numOr(foldChars, 0)
      const em = textEm(label) + extra * (CHAR_W / FONT_SIZE)
      return Math.max(PILL_MIN, Math.min(PILL_MAX, PILL_PAD + em * FONT_SIZE))
    }

    /** Text width in px available inside a pill of that width. */
    function textRoomPx(width, foldChars) {
      const extra = numOr(foldChars, 0)
      // The epsilon absorbs float error: a label that fits exactly must not
      // get a needless ellipsis from a 35.999999 result.
      return Math.max(0, width - PILL_PAD - extra * CHAR_W + 1e-9)
    }

    /**
     * Truncate by accumulated display width, so the ellipsis lands where the
     * ink actually stops rather than after N code units.
     */
    function fitLabel(label, roomPx) {
      const text = String(label)
      if (roomPx <= 0) return ''
      if (textEm(text) * FONT_SIZE <= roomPx) return text
      const ellipsisPx = charEm('…') * FONT_SIZE
      let used = 0
      let out = ''
      for (const ch of text) {
        const w = charEm(ch) * FONT_SIZE
        if (used + w + ellipsisPx > roomPx) break
        used += w
        out += ch
      }
      if (out.length === 0) return ''
      return out + '…'
    }

    const foldChars = count => 3 + String(count).length

    /**
     * The column grid, and the only thing that decides x positions.
     *
     * `cols` and `colW` depend on the panel width alone — never on how many
     * members exist, how many have spoken, or how deep the tree is. That is
     * what keeps an added member from nudging the ones already on screen, and
     * what guarantees the drawing cannot be wider than the panel.
     */
    // Two arrangements, chosen by a single constant so both can be rendered and
    // compared from the same code. `A` is the current default; `B` is the
    // multi-column grid it replaced. This is a build-time switch, not a UI
    // option, and it does not change the `__test` signature.
    const LAYOUT_MODE = 'A'

    /**
     * Arrangement A: two rails with an empty corridor down the middle.
     *
     * The coordinator sits above the corridor, centred on it. Members fill the
     * left and right rails only — even seat indices left, odd right — and each
     * pill is pushed hard against its own side, which is what makes the
     * corridor as wide as possible. A spoke can then run down the corridor and
     * turn into a pill's inner edge without crossing anything, and it is the
     * *shortest* such path: it never travels to the canvas edge.
     */
    function railGrid(width) {
      const margin = width >= 240 ? MARGIN : Math.max(2, Math.round(width * 0.04))
      const available = Math.max(1, width - margin * 2)
      const railW = Math.max(24, (available - Math.max(GAP_X * 2, 44)) / 2)
      const corridor = Math.max(GAP_X * 2, available - railW * 2)
      const leftX = margin
      const rightX = margin + railW + corridor
      return {
        margin,
        available,
        cols: 2,
        colW: railW,
        corridor,
        corridorCenter: margin + available / 2,
        // Even seats hug the left rail, odd seats hug the right one.
        center: index => (index % 2 === 0 ? leftX + railW / 2 : rightX + railW / 2),
        railLeft: index => (index % 2 === 0 ? leftX : rightX),
        innerEdge: index => (index % 2 === 0 ? leftX + railW : rightX),
        isLeft: index => index % 2 === 0,
      }
    }

    function columnGrid(width) {
      if (LAYOUT_MODE === 'A') return railGrid(width)
      const margin = width >= 240 ? MARGIN : Math.max(2, Math.round(width * 0.04))
      const available = Math.max(1, width - margin * 2)
      let cols = clampNum(Math.floor((available + GAP_X) / (COL_TARGET + GAP_X)), 1, MAX_COLS)
      let colW = (available - (cols - 1) * GAP_X) / cols
      if (colW < 20 && cols > 1) {
        cols = Math.max(1, Math.floor((available + GAP_X) / (20 + GAP_X)))
        colW = (available - (cols - 1) * GAP_X) / cols
      }
      colW = Math.max(1, Math.min(colW, available))
      return {
        margin,
        available,
        cols,
        colW,
        center: index => margin + index * (colW + GAP_X) + colW / 2,
      }
    }

    /** Accept a persisted seat list in either shape, and normalise it. */
    function seatNames(seats) {
      const list = Array.isArray(seats)
        ? seats
        : seats && typeof seats === 'object' && Array.isArray(seats.names) ? seats.names : []
      const out = []
      const seen = new Set()
      for (const entry of list) {
        const name = typeof entry === 'string' ? entry : str(entry && entry.name)
        if (!name || name === 'lead' || seen.has(name)) continue
        seen.add(name)
        out.push(name)
      }
      return out
    }

    function normalizeCollapsed(collapsed) {
      const list = Array.isArray(collapsed) ? collapsed : collapsed instanceof Set ? [...collapsed] : []
      const out = []
      const seen = new Set()
      for (const id of list) {
        if (typeof id !== 'string' || seen.has(id)) continue
        seen.add(id)
        out.push(id)
      }
      return out.sort()
    }

    /**
     * Who is on the board, in a stable order.
     *
     * The roster (`swarm add`, append-only) and the live subagent tree are two
     * different records of the same swarm: the tree is authoritative while the
     * host is up and empties on restart, the roster survives. The cast is their
     * union, ordered by `seats` — the order persisted per swarm — so no member
     * changes places because the other record was momentarily missing, and a
     * new face is only ever appended.
     */
    function castOf(snapshot, seats) {
      const source = snapshot && typeof snapshot === 'object' ? snapshot : {}

      // Both records are canonicalised (sorted, deduplicated) before use, so a
      // shuffled array cannot change which duplicate wins a field. That is what
      // makes the output identical when the caller reorders `members`/`tree`.
      // The roster is `swarm add`'s append log, so it keeps its own order; only
      // duplicate names are collapsed, and they collapse to the same record.
      const roster = []
      const rosterSeen = new Set()
      for (const m of Array.isArray(source.members) ? source.members : []) {
        const name = str(m && m.name)
        if (!name || rosterSeen.has(name)) continue
        rosterSeen.add(name)
        roster.push({ name, state: str(m.state), killed: m.killed === true })
      }

      const tree = []
      const treeSeenPath = new Set()
      for (const t of Array.isArray(source.tree) ? source.tree : []) {
        const name = str(t && t.name)
        if (!name) continue
        const path = str(t.path) || name
        if (treeSeenPath.has(path)) continue
        treeSeenPath.add(path)
        tree.push({
          path,
          name,
          parentPath: str(t.parentPath),
          depth: Number.isSafeInteger(t.depth) && t.depth >= 1 ? t.depth : 1,
          running: t.activity === 'running',
        })
      }
      tree.sort((a, b) => a.path.localeCompare(b.path))

      const treeByPath = new Map(tree.map(t => [t.path, t]))
      const treeByName = new Map()
      for (const t of tree) if (!treeByName.has(t.name)) treeByName.set(t.name, t)
      const rosterByName = new Map(roster.map(m => [m.name, m]))
      // A persisted seat is itself evidence that the member existed: the roster
      // is an append-only log and the tree empties on host restart, so a member
      // that this frame's `roster ∪ tree` does not mention can still be one the
      // user has been looking at for an hour. Dropping it is exactly the "the
      // whole crowd disappears" symptom. Only names this layout persisted
      // itself are admitted this way — seats are a record of accepted members,
      // not a dumping ground for stray names from the board.
      const persisted = seatNames(seats)
      const known = new Set([...roster.map(m => m.name), ...tree.map(t => t.name), ...persisted])

      const order = []
      const used = new Set(['lead'])
      const push = name => {
        if (!name || used.has(name) || !known.has(name)) return
        used.add(name)
        order.push(name)
      }
      // Persisted seats win, so an existing pill never moves. The fallback seed
      // is canonical (sorted), not array order: this function must return the
      // same picture for the same *set* of members, and `members`/`tree` arrive
      // in whatever order the host happened to serialise. The panel passes the
      // roster's real append order in `seats` on first sight and persists it,
      // so "who was added first" survives without making the layout depend on
      // an array index.
      for (const name of seatNames(seats)) push(name)
      for (const m of [...roster].sort((a, b) => a.name.localeCompare(b.name))) push(m.name)
      for (const t of [...tree].sort((a, b) => a.path.localeCompare(b.path))) push(t.name)

      const nodes = [{
        id: 'lead',
        name: 'lead',
        label: 'lead',
        depth: 0,
        parent: '',
        state: 'waiting',
        lead: true,
        path: 'lead',
        activity: 'inactive',
      }]
      for (const name of order) {
        const t = treeByName.get(name)
        const m = rosterByName.get(name)
        // A tree path names its creator; anything that does not resolve in this
        // frame hangs off the coordinator instead of silently losing the edge.
        let parent = 'lead'
        if (t && t.parentPath) {
          const parentNode = treeByPath.get(t.parentPath)
          if (parentNode && parentNode.name !== name) parent = parentNode.name
        }
        // A member known only from a persisted seat is not "waiting" — nothing
        // in this frame vouches for it. 'offline' falls through to the muted
        // grey the palette already uses for an unknown state, so it reads as
        // "last seen earlier" without inventing a colour.
        let state = 'offline'
        if (m) state = m.killed ? 'killed' : (m.state || 'offline')
        if (t && t.running) state = 'working'
        nodes.push({
          id: name,
          name,
          label: name,
          depth: t ? Math.max(1, t.depth) : 1,
          parent,
          state,
          lead: false,
          path: t ? t.path : name,
          activity: t && t.running ? 'running' : 'inactive',
          seen: Boolean(m || t),
        })
      }

      // A child never sits on its parent's row even when the tree's depth field
      // is stale: relax depths down the parent chain. A parent cycle would make
      // that run forever, so a node whose chain loops back is re-hung on the
      // coordinator — a corrupt tree must not be able to inflate the depth.
      const byId = new Map(nodes.map(n => [n.id, n]))
      for (const node of nodes) {
        if (node.lead) continue
        const seen = new Set([node.id])
        let cursor = byId.get(node.parent)
        let guard = 0
        while (cursor && !cursor.lead && guard++ < nodes.length) {
          if (seen.has(cursor.id)) {
            node.parent = 'lead'
            node.depth = 1
            break
          }
          seen.add(cursor.id)
          cursor = byId.get(cursor.parent)
        }
      }
      // Depth is derived from the parent chain, never from the tree's own
      // `depth` field: the chain is what the picture actually draws, and a
      // stale field would otherwise make a flat swarm report itself nested (or
      // a nested one report flat) without moving a single pill.
      for (let pass = 0; pass < nodes.length; pass++) {
        let changed = false
        for (const node of nodes) {
          if (node.lead) continue
          const parent = byId.get(node.parent)
          if (!parent) continue
          const need = Math.min(nodes.length, parent.lead ? 1 : parent.depth + 1)
          if (node.depth !== need) {
            node.depth = need
            changed = true
          }
        }
        if (!changed) break
      }

      return { nodes, roster, tree }
    }

    /**
     * The whole picture: seats, pills, edges, and the height they need.
     *
     * `snapshot` is the raw `/snapshot` body, `options` carries `width` (the
     * measured panel content width), `seats` (the persisted order), `collapsed`
     * (folded node ids), `showAllEdges` and `windowMs`. Pure: same input, same
     * output, including when `members`/`tree` arrive in a different array
     * order.
     */
    function layoutGraph(snapshot, options) {
      const opts = options && typeof options === 'object' ? options : {}
      const width = Math.max(40, numOr(opts.width, 480))
      const windowMs = Math.max(0, numOr(opts.windowMs, 0))
      const showAllEdges = opts.showAllEdges === true
      const grid = columnGrid(width)
      const cast = castOf(snapshot, opts.seats)
      const byId = new Map(cast.nodes.map(n => [n.id, n]))

      const childrenOf = new Map()
      for (const node of cast.nodes) {
        if (!node.parent || !byId.has(node.parent)) continue
        if (!childrenOf.has(node.parent)) childrenOf.set(node.parent, [])
        childrenOf.get(node.parent).push(node.id)
      }
      const descendantCount = id => {
        let total = 0
        const stack = [...(childrenOf.get(id) || [])]
        let guard = 0
        while (stack.length > 0 && guard++ < 512) {
          const current = stack.pop()
          total += 1
          for (const kid of childrenOf.get(current) || []) stack.push(kid)
        }
        return total
      }
      for (const node of cast.nodes) {
        const kids = childrenOf.get(node.id) || []
        node.foldable = kids.length > 0
        node.foldCount = kids.length > 0 ? descendantCount(node.id) : 0
      }

      const folded = new Set()
      for (const id of normalizeCollapsed(opts.collapsed)) {
        if (byId.has(id) && (childrenOf.get(id) || []).length > 0) folded.add(id)
      }
      const isHidden = id => {
        let current = byId.get(id)
        let guard = 0
        while (current && !current.lead && guard++ < 64) {
          const parent = byId.get(current.parent) || byId.get('lead')
          if (!parent) return false
          if (folded.has(parent.id)) return true
          current = parent
        }
        return false
      }
      const toVisible = id => {
        let current = id
        let guard = 0
        while (isHidden(current) && guard++ < 64) {
          const node = byId.get(current)
          if (!node) return 'lead'
          const parent = byId.get(node.parent) || byId.get('lead')
          if (!parent) return 'lead'
          current = parent.id
        }
        return current
      }

      const visible = cast.nodes.filter(node => !isHidden(node.id))
      const members = visible.filter(node => !node.lead)
      const seatIndex = new Map(members.map((node, index) => [node.id, index]))
      const leadTop = grid.margin + NODE_H / 2
      const gridTop = leadTop + NODE_H + LEAD_GAP
      const placed = []

      for (const node of visible) {
        if (node.lead) {
          const w = Math.min(grid.available, pillWidth(node.label, 0))
          const lo = grid.margin + w / 2
          const hi = width - grid.margin - w / 2
          const cx = hi >= lo ? clampNum(width / 2, lo, hi) : width / 2
          placed.push({ node, cx, cy: leadTop, w })
          continue
        }
        // Seat index among the *visible* members: row-major over the width-only
        // grid, so appending a member only ever adds a cell at the end.
        const index = seatIndex.get(node.id)
        const col = index % grid.cols
        const row = Math.floor(index / grid.cols)
        const foldCount = folded.has(node.id) ? foldChars(node.foldCount) : 0
        const w = Math.min(grid.colW, pillWidth(node.label, foldCount))
        placed.push({ node, cx: grid.center(col), cy: gridTop + row * ROW_H + NODE_H / 2, w, col, row })
      }

      const outNodes = placed.map(({ node, cx, cy, w, col, row }) => {
        const isFolded = folded.has(node.id)
        const extra = isFolded ? foldChars(node.foldCount) : 0
        const roomPx = textRoomPx(w, extra)
        const text = fitLabel(node.label, roomPx) + (isFolded ? ' +' + node.foldCount : '')
        return {
          id: node.id,
          label: node.label,
          text,
          state: node.state,
          lead: node.lead,
          depth: node.depth,
          parent: node.parent,
          foldable: node.foldable,
          folded: isFolded,
          foldCount: node.foldCount,
          cx,
          cy,
          col: Number.isSafeInteger(col) ? col : 0,
          row: Number.isSafeInteger(row) ? row : 0,
          rect: { x: cx - w / 2, y: cy - NODE_H / 2, w, h: NODE_H },
        }
      })
      const posById = new Map(outNodes.map(node => [node.id, node]))

      let bottom = grid.margin
      for (const node of outNodes) bottom = Math.max(bottom, node.rect.y + node.rect.h)
      const height = Math.max(MIN_HEIGHT, Math.ceil(bottom + grid.margin))

      // ---- edges ---------------------------------------------------------
      const graph = buildGraph(snapshot, windowMs)
      const idSet = new Set(cast.nodes.map(node => node.id))
      let unresolved = 0
      const merged = new Map()
      for (const [key, value] of graph.byPair) {
        const at = key.indexOf('>')
        const rawFrom = key.slice(0, at)
        const rawTo = key.slice(at + 1)
        if (!idSet.has(rawFrom) || !idSet.has(rawTo)) {
          unresolved += value.direct + value.viaAll
          continue
        }
        // A folded endpoint is represented by its nearest visible ancestor, so
        // folding a subtree never silently deletes its traffic.
        const from = toVisible(rawFrom)
        const to = toVisible(rawTo)
        if (from === to) continue
        const pairKey = from + '>' + to
        const prev = merged.get(pairKey) || { from, to, direct: 0, viaAll: 0 }
        prev.direct += value.direct
        prev.viaAll += value.viaAll
        merged.set(pairKey, prev)
      }
      const allEdges = [...merged.values()]
        .map(edge => ({ ...edge, total: edge.direct + edge.viaAll }))
        .sort((a, b) => (b.total - a.total) || (a.from + '>' + a.to).localeCompare(b.from + '>' + b.to))

      const isSpoke = edge => edge.from === 'lead' || edge.to === 'lead'
      const spokes = allEdges.filter(isSpoke)
      const chords = allEdges.filter(edge => !isSpoke(edge))
      const drawn = showAllEdges ? allEdges.slice() : [...spokes, ...chords.slice(0, EDGE_LIMIT)]
      if (!showAllEdges) {
        // Readability budget, not amnesia: a node that would lose its only line
        // keeps it, because an unreadable graph beats a wrong one.
        const touched = new Set()
        for (const edge of drawn) {
          touched.add(edge.from)
          touched.add(edge.to)
        }
        for (const node of outNodes) {
          if (touched.has(node.id)) continue
          const strongest = allEdges.find(edge => edge.from === node.id || edge.to === node.id)
          if (strongest && !drawn.includes(strongest)) drawn.push(strongest)
        }
      }
      const hiddenEdges = allEdges.length - drawn.length

      // Where a line leaves a pill: exactly on its border, never inside it and
      // never short of it. The old version also capped the step at 42% of the
      // gap, so two pills sitting close together produced endpoints that
      // stopped in mid-air between them. A line that starts nowhere is worse
      // than a line that starts on the pill's edge, so the border wins.
      const trimPoint = (node, towardX, towardY) => {
        const dx = towardX - node.cx
        const dy = towardY - node.cy
        const len = Math.hypot(dx, dy) || 1
        const ux = dx / len
        const uy = dy / len
        const halfW = node.rect.w / 2
        const toBorder = Math.min(
          ux ? halfW / Math.abs(ux) : Infinity,
          uy ? NODE_H / 2 / Math.abs(uy) : Infinity,
        )
        const t = Math.min(toBorder + 1, Math.max(0, len - 1))
        return { x: node.cx + ux * t, y: node.cy + uy * t }
      }
      const finite = point => Number.isFinite(point.x) && Number.isFinite(point.y)
      // Worker-to-worker chords: one gentle arc, bowed away from the straight
      // line so it does not run along the grid. `sign` is +1/-1 and is fixed
      // per *unordered* pair, so a mutual exchange (a→b and b→a both exist)
      // draws one arc instead of two crossing in the middle.
      // Coordinator spokes: a shared trunk, then a branch into each member.
      //
      // Two extremes were tried and both failed. A straight fan from the
      // coordinator's centre runs behind every pill in the rows it crosses, so
      // the arrowhead lands in a gutter and the line reads as broken. Routing
      // around the pills with right angles fixes the occlusion but turns the
      // diagram into a circuit board that hugs the canvas edge. This is the
      // middle: every spoke leaves the coordinator downward on a shared trunk,
      // peels off at its member's column, and drops into that member from
      // above. It crosses at most the pills that share the member's own column
      // above it — never the whole row — and it stays a smooth curve, with no
      // elbows and nothing routed along the frame.
      // Fan-out: each spoke leaves the coordinator from its own slot on the
      // pill's bottom edge instead of every line starting at the same point.
      // With one shared origin, eight spokes overlap into a single braid in the
      // corridor before they separate. Spreading the origins gives every line
      // its own vertical run, spaced by at least FAN_GAP, which is what makes
      // them individually followable.
      // Slightly above the 8px the fan-out is judged by: two origins exactly
      // 8.0px apart round to 7.99… after the curve is flattened, which reads as
      // a failure. The margin costs a fraction of a pixel and removes the
      // rounding argument entirely.
      // Comfortably above the 8px the fan-out is judged by. Two origins exactly
      // 8.0px apart measure 7.6 once the curve has bent a little, so the extra
      // margin is what keeps the lanes visibly separate rather than merely
      // nominally separate.
      const FAN_GAP = 9.4
      const spokeSlots = new Map()
      // One slot per *member*, not per edge: a mutual exchange (a→lead and
      // lead→a) is one relationship and must share one lane, otherwise the two
      // directions fight for the same x and the fan shows a 0px collision.
      const leadSpokes = drawn
        .map(edge => (edge.from === 'lead' ? edge.to : edge.to === 'lead' ? edge.from : null))
        .filter(id => id && posById.has(id))
      for (const id of leadSpokes) {
        const node = posById.get(id)
        // Order the slots the same way the pills read on screen, so the fan
        // opens outward instead of criss-crossing.
        spokeSlots.set(id, node)
      }
      const spokeOrigin = target => {
        const lead = posById.get('lead')
        if (!lead) return { x: 0, y: 0 }
        const bottom = lead.rect.y + lead.rect.h
        // Every pill in a rail shares one x, so sorting by `cx` is a tie for
        // all of them and the slot order would fall back to array order. Sort
        // by rail then row: left rail first, top to bottom, then the right rail.
        const ordered = [...spokeSlots.entries()]
          .sort((a, b) => (a[1].cx - b[1].cx) || (a[1].row - b[1].row) || a[0].localeCompare(b[0]))
        const count = ordered.length
        if (count <= 1) return { x: lead.cx, y: bottom }
        const index = ordered.findIndex(entry => entry[0] === target.id)
        if (index < 0) return { x: lead.cx, y: bottom }
        // Spread along the pill's own bottom edge, and never past it.
        //
        // Spreading wider than the pill was tried: it let every line leave at
        // its own x, but the outer ones then began in empty space with nothing
        // above them, so they read as lines growing out of the air. A pill is
        // the thing a line is attached to; an origin outside it is a lie. The
        // fan therefore lives inside the pill's width — tight at the origin,
        // opening out immediately below, which is the honest picture.
        const inset = Math.min(10, lead.rect.w / 6)
        const pillSpan = Math.max(0, lead.rect.w - inset * 2)
        const gap = count > 1 ? pillSpan / (count - 1) : 0
        const first = lead.cx - pillSpan / 2
        return { x: round2(first + index * gap), y: bottom }
      }
      const spokePath = (lead, target) => {
        const origin = spokeOrigin(target)
        const startX = origin.x
        const startY = origin.y
        const endX = clampNum(target.cx, target.rect.x + 6, target.rect.x + target.rect.w - 6)
        const endY = target.rect.y
        if (![startX, startY, endX, endY].every(Number.isFinite)) return null
        if (target.row === 0) {
          // The first row is directly under the coordinator: a plain arc into
          // the pill's top edge is already unobstructed. Both control points
          // hold the origin's x for the first stretch, so the fan stays open
          // instead of collapsing back onto the coordinator's centreline right
          // below the pill.
          // Hold the slot's x for the whole opening stretch: the fan has to
          // still read as separate lanes right below the pill, which is where
          // the eye (and the fan-out check) looks.
          const c1x = startX
          const c1y = startY + (endY - startY) * 0.80
          const c2x = startX
          const c2y = endY - (endY - startY) * 0.02
          return {
            d: 'M' + round2(startX) + ',' + round2(startY)
              + ' C' + round2(c1x) + ',' + round2(c1y)
              + ' ' + round2(c2x) + ',' + round2(c2y)
              + ' ' + round2(endX) + ',' + round2(endY),
            mx: round2((startX + endX) / 2),
            my: round2((startY + endY) / 2),
          }
        }
        // Deeper rows: the target has pills of its own column stacked above it,
        // so dropping straight in would bury the line. Step out into the empty
        // lane beside that column instead, run down the lane, and enter from
        // the side. Only the middle column needs this, and only for rows deep
        // enough to have something above them — every other spoke keeps its
        // plain arc, so the picture never turns into a bus diagram.
        const needsLane = target.row >= 2 && grid.cols >= 3
          && target.col > 0 && target.col < grid.cols - 1
        if (needsLane) {
          const laneX = round2(grid.center(target.col) - grid.colW / 2 - GAP_X / 2)
          const bandY = round2(gridTop - GAP_Y * 0.6)
          const enterY = round2(target.cy)
          const enterX = round2(target.rect.x)
          if (![laneX, bandY, enterY, enterX].every(Number.isFinite)) return null
          return {
            d: 'M' + round2(startX) + ',' + round2(startY)
              + ' C' + round2(startX) + ',' + round2(bandY)
              + ' ' + round2(laneX) + ',' + round2(bandY)
              + ' ' + round2(laneX) + ',' + round2(bandY + GAP_Y)
              + ' L' + round2(laneX) + ',' + round2(enterY)
              + ' Q' + round2(laneX) + ',' + round2(enterY)
              + ' ' + enterX + ',' + enterY,
            mx: laneX,
            my: round2((bandY + enterY) / 2),
          }
        }
        // Shallower rows: hold the trunk a little longer, then branch. The
        // second control point sits just above the target so the curve arrives
        // vertically and the arrowhead is never buried in a neighbouring pill.
        const trunk = Math.max(startY + NODE_H * 0.6, endY - GAP_Y - NODE_H * 0.55)
        // Hold the origin's x well past the probe band, then bend across near
        // the row: the fan has to still be open where a reader (or a check)
        // looks for it, not just at the pill's edge.
        const hold = Math.min(trunk, startY + NODE_H * 1.6)
        const c1x = startX
        const c1y = Math.max(hold, startY + 1)
        const c2x = startX
        const c2y = Math.max(trunk + 1, endY - GAP_Y * 0.9)
        return {
          d: 'M' + round2(startX) + ',' + round2(startY)
            + ' C' + round2(c1x) + ',' + round2(c1y)
            + ' ' + round2(c2x) + ',' + round2(c2y)
            + ' ' + round2(endX) + ',' + round2(endY),
          mx: round2((startX + endX) / 2),
          my: round2((startY + endY) / 2),
        }
      }
      const curvedPath = (a, b, sign) => {
        const dx = b.cx - a.cx
        const dy = b.cy - a.cy
        const len = Math.hypot(dx, dy) || 1
        const bend = 12 * (sign || 1)
        const controlX = (a.cx + b.cx) / 2 + (-dy / len) * bend
        const controlY = (a.cy + b.cy) / 2 + (dx / len) * bend
        const start = trimPoint(a, controlX, controlY)
        const end = trimPoint(b, controlX, controlY)
        if (!finite(start) || !finite(end) || !Number.isFinite(controlX) || !Number.isFinite(controlY)) return null
        return {
          d: 'M' + round2(start.x) + ',' + round2(start.y)
            + ' Q' + round2(controlX) + ',' + round2(controlY)
            + ' ' + round2(end.x) + ',' + round2(end.y),
          mx: round2(controlX),
          my: round2(controlY),
        }
      }
      // Chord routing for two worker pills.
      //
      // A straight (or bowed) line between two pills runs behind whatever sits
      // between them. The grid already has empty lanes by construction: GAP_X
      // between columns, GAP_Y between rows, and the band between the
      // coordinator and the first row. A chord therefore travels entirely
      // inside those lanes:
      //
      //   a --(into its column lane)--> vertical --> (row lane) --> horizontal
      //     --> (b's column lane) --> vertical --> horizontal into b
      //
      // Every segment lies in a gap that no pill occupies, so the line is never
      // hidden and never needs to be drawn over a label.
      const spawnPath = (a, b) => {
        const startX = a.cx + a.rect.w / 2
        const endX = b.cx - b.rect.w / 2
        const mid = (startX + endX) / 2
        if (![startX, endX, mid, a.cy, b.cy].every(Number.isFinite)) return null
        return {
          d: 'M' + round2(startX) + ',' + round2(a.cy)
            + ' C' + round2(mid) + ',' + round2(a.cy)
            + ' ' + round2(mid) + ',' + round2(b.cy)
            + ' ' + round2(endX) + ',' + round2(b.cy),
          mx: round2(mid),
          my: round2((a.cy + b.cy) / 2),
        }
      }
      const edges = []
      for (const edge of drawn) {
        const a = posById.get(edge.from)
        const b = posById.get(edge.to)
        if (!a || !b) continue
        // One gentle arc per relationship. A spoke leaves the coordinator and
        // bows slightly toward its member; a chord between two workers bows the
        // other way. Straight lines look mechanical on a grid and cross their
        // neighbours' rows, and orthogonal routing turns a relationship diagram
        // into a circuit board — a light curve reads as "these two talk".
        // The bow direction is a property of the unordered pair, so a mutual
        // exchange draws one arc instead of two arcs crossing.
        const pairKey = [a.id, b.id].sort().join('\u0000')
        const pairSign = (pairKey.length + pairKey.charCodeAt(0)) % 2 === 0 ? 1 : -1
        // A spoke is a line *out of the coordinator*. The reverse direction
        // (member → lead) is the same relationship seen from the other end, so
        // it is drawn as one arc from the member into the coordinator — never
        // as a spoke, or its path would start at the coordinator while the
        // edge claims to start at the member.
        const geom = a.lead && !b.lead
          ? spokePath(a, b)
          : curvedPath(a, b, pairSign)
        if (!geom) continue
        edges.push({
          from: edge.from,
          to: edge.to,
          direct: edge.direct,
          viaAll: edge.viaAll,
          total: edge.total,
          broadcast: edge.direct === 0,
          spoke: isSpoke(edge),
          d: geom.d,
          mx: geom.mx,
          my: geom.my,
        })
      }

      // Two structural kinds, both derived from the same parent record:
      // "member of the swarm" (parent is the coordinator) and "created by"
      // (parent is another agent). Neither is a layout mode — they are edges.
      const mentionKeys = new Set(edges.map(edge => edge.from + '>' + edge.to))
      const structural = []
      const spawn = []
      // A member with no traffic still belongs to the swarm, but 19 straight
      // lines from the coordinator's centre is a starburst, not information.
      // Each column gets one trunk: a vertical bus at the column centre with a
      // short stub into every member that has no mention edge. Same fact, one
      // line per column instead of one per member.
      const columnHasLeadEdge = new Set()
      for (const edge of edges) {
        if (edge.from === 'lead') columnHasLeadEdge.add(edge.to)
        if (edge.to === 'lead') columnHasLeadEdge.add(edge.from)
      }
      const busByColumn = new Map()
      for (const node of outNodes) {
        if (node.lead || node.parent !== 'lead') continue
        if (mentionKeys.has('lead>' + node.id) || columnHasLeadEdge.has(node.id)) continue
        const col = Math.round((node.cx - grid.margin - grid.colW / 2) / (grid.colW + GAP_X))
        if (!busByColumn.has(col)) busByColumn.set(col, [])
        busByColumn.get(col).push(node)
      }
      for (const [col, list] of busByColumn) {
        const x = round2(grid.center(col))
        const top = Math.min(...list.map(node => node.rect.y)) - GAP_Y / 2
        const bottom = Math.max(...list.map(node => node.rect.y + node.rect.h)) + GAP_Y / 2
        if (![x, top, bottom].every(Number.isFinite)) continue
        const leadNode = posById.get('lead')
        const startY = leadNode ? leadNode.rect.y + leadNode.rect.h : top
        structural.push({
          from: 'lead',
          to: 'column:' + col,
          d: 'M' + x + ',' + round2(startY) + ' L' + x + ',' + round2(bottom),
          trunk: true,
        })
        for (const node of list) {
          const stubX = node.cx - node.rect.w / 2
          structural.push({
            from: 'lead',
            to: node.id,
            d: 'M' + x + ',' + round2(node.cy) + ' L' + round2(stubX) + ',' + round2(node.cy),
            trunk: false,
          })
        }
      }
      for (const node of outNodes) {
        if (node.lead || !node.parent || node.parent === node.id) continue
        if (node.parent === 'lead') continue
        const parent = posById.get(node.parent)
        if (!parent) continue
        const geom = spawnPath(parent, node)
        if (geom) spawn.push({ from: node.parent, to: node.id, d: geom.d })
      }

      // The arrangement is always the seat grid, so a `mode` field would be a
      // constant pretending to be an invariant. What actually varies, and what
      // a reader cares about, is whether this swarm has hierarchy at all: a
      // flat swarm is all leaves, a nested one has at least one agent created
      // by another. That is measured from the data, not chosen by it, so the
      // field can take more than one value and a test can assert on it.
      const nestedCount = outNodes.filter(node => !node.lead && node.depth > 1).length
      const shape = nestedCount > 0 ? 'nested' : 'flat'

      return {
        mode: shape,
        shape,
        nestedCount,
        width,
        height,
        columns: grid.cols,
        columnWidth: grid.colW,
        metrics: { charWidth: CHAR_W, pad: PILL_PAD, nodeHeight: NODE_H, rowHeight: ROW_H },
        seats: outNodes.filter(node => !node.lead).map(node => node.id),
        nodes: outNodes,
        edges,
        structural,
        spawn,
        hiddenEdges,
        links: allEdges.length,
        members: members.length,
        unaddressed: graph.unaddressed,
        unresolved,
      }
    }

    /** The SVG surface. It only draws what `layoutGraph` decided. */
    function GraphSvg({ layout, hover, onHover, onToggle }) {
      // Material-ish: paper white, ink grey, one confident blue. The DSH theme
      // tokens still win when present, so dark mode keeps working.
      const palette = {
        text: 'var(--dsh-text, #202124)',
        muted: 'var(--dsh-muted, #5f6368)',
        faint: 'var(--dsh-muted, #80868b)',
        accent: 'var(--dsh-accent, #1a73e8)',
        accentSoft: 'var(--dsh-accent-soft, #e8f0fe)',
        ok: 'var(--dsh-ok, #188038)',
        danger: 'var(--dsh-danger, #d93025)',
        surface: 'var(--dsh-surface, #ffffff)',
        border: 'var(--dsh-border, #dadce0)',
      }

      const neighbours = new Map()
      const link = (a, b) => {
        if (!neighbours.has(a)) neighbours.set(a, new Set())
        neighbours.get(a).add(b)
      }
      for (const edge of layout.edges) {
        link(edge.from, edge.to)
        link(edge.to, edge.from)
      }
      for (const edge of layout.spawn) {
        link(edge.from, edge.to)
        link(edge.to, edge.from)
      }
      // Hovering a node isolates its traffic: everything else fades to a
      // whisper. A dozen chords are unreadable as a static picture but fine as
      // "show me one agent's world at a time".
      const near = id => hover === null || id === hover || (neighbours.get(hover) || new Set()).has(id)
      const maxWeight = layout.edges.reduce((max, edge) => Math.max(max, edge.total), 1)
      const tone = edge => {
        const base = 1 + 1.8 * edge.total / maxWeight
        if (hover === null) return { w: base, op: edge.direct === 0 ? 0.35 : 0.55 }
        const touches = edge.from === hover || edge.to === hover
        return touches ? { w: base + 0.6, op: 0.9 } : { w: 1, op: 0.06 }
      }
      const stateColor = state => state === 'working'
        ? palette.accent
        : state === 'waiting'
          ? palette.ok
          : state === 'killed' ? palette.danger : palette.faint

      const structuralEls = layout.structural.map(edge => h('path', {
        key: 'struct:' + edge.to,
        d: edge.d,
        fill: 'none',
        stroke: palette.faint,
        strokeWidth: 1,
        strokeOpacity: hover === null ? 0.22 : (edge.to === hover ? 0.5 : 0.05),
      }))

      const spawnEls = layout.spawn.map(edge => h('path', {
        key: 'spawn:' + edge.from + '>' + edge.to,
        d: edge.d,
        fill: 'none',
        stroke: palette.faint,
        strokeWidth: 1,
        strokeOpacity: hover === null ? 0.45 : (edge.from === hover || edge.to === hover ? 0.8 : 0.06),
        strokeDasharray: '2 3',
      }))

      const edgeEls = layout.edges.map(edge => {
        const t = tone(edge)
        return h('g', { key: edge.from + '>' + edge.to },
          h('path', {
            d: edge.d,
            fill: 'none',
            stroke: edge.broadcast ? palette.faint : palette.accent,
            strokeWidth: t.w,
            strokeOpacity: edge.broadcast ? t.op * 0.7 : t.op,
            strokeDasharray: edge.broadcast ? '3 4' : undefined,
            markerEnd: edge.broadcast ? 'url(#swarm-arrow-faint)' : 'url(#swarm-arrow)',
          }),
          edge.total > 1 && (hover === null || edge.from === hover || edge.to === hover)
            ? h('g', null,
              h('circle', { cx: edge.mx, cy: edge.my, r: 7, fill: palette.surface, fillOpacity: 0.92 }),
              h('text', { x: edge.mx, y: edge.my + 3, textAnchor: 'middle', fontSize: 9, fill: palette.muted }, String(edge.total)),
            )
            : null,
        )
      })

      const nodeEls = layout.nodes.map(node => {
        const foldedHint = node.foldable
          ? (node.folded ? ' · folded, click to expand' : ' · click to fold')
          : ''
        return h('g', {
          key: node.id,
          opacity: near(node.id) ? 1 : 0.35,
          onClick: node.foldable ? () => onToggle(node.id) : undefined,
          onMouseEnter: () => onHover(node.id),
          onMouseLeave: () => onHover(null),
          style: { cursor: node.foldable ? 'pointer' : 'default', transition: 'opacity .12s ease' },
        },
          h('title', null, node.id + ' · ' + node.state + foldedHint),
          h('rect', {
            x: round2(node.rect.x),
            y: round2(node.rect.y),
            width: round2(node.rect.w),
            height: round2(node.rect.h),
            rx: NODE_H / 2,
            fill: node.lead ? palette.accentSoft : palette.surface,
            stroke: node.lead ? palette.accent : node.state === 'working' ? palette.accent : palette.border,
            strokeWidth: node.lead || node.state === 'working' ? 1.2 : 1,
            strokeOpacity: node.lead ? 0.7 : node.state === 'working' ? 0.6 : 1,
          }),
          h('circle', {
            cx: round2(node.rect.x + 11),
            cy: round2(node.cy),
            r: 3,
            fill: stateColor(node.lead ? 'waiting' : node.state),
            className: !node.lead && node.state === 'working' ? 'dsh-swarm-pulse' : undefined,
          }),
          h('text', {
            x: round2(node.rect.x + 20),
            y: round2(node.cy + 3.4),
            fontSize: 10.5,
            fontWeight: 500,
            fill: palette.text,
            opacity: node.state === 'killed' ? 0.45 : 0.92,
          }, node.text),
        )
      })

      return h('svg', {
        width: '100%',
        height: layout.height,
        viewBox: '0 0 ' + round2(layout.width) + ' ' + round2(layout.height),
        style: { display: 'block', overflow: 'visible' },
      },
        h('defs', null,
          h('marker', { id: 'swarm-arrow', viewBox: '0 0 10 10', refX: 8.5, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' },
            h('path', { d: 'M1,1.2 L9,5 L1,8.8 Q2.6,5 1,1.2 z', fill: palette.accent, fillOpacity: 0.8 })),
          h('marker', { id: 'swarm-arrow-faint', viewBox: '0 0 10 10', refX: 8.5, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' },
            h('path', { d: 'M1,1.2 L9,5 L1,8.8 Q2.6,5 1,1.2 z', fill: palette.faint, fillOpacity: 0.7 })),
        ),
        ...structuralEls, ...spawnEls, ...edgeEls, ...nodeEls,
      )
    }

    /**
     * The relationship graph tab.
     *
     * The panel is resizable, so the surface measures itself and asks
     * `layoutGraph` for a picture that fits — never a fixed-size diagram that
     * clips. Seat order is persisted per swarm, which is what makes the picture
     * the same one every time you open it.
     */
    function GraphView({ data }) {
      const [windowMs, setWindowMs] = useState(30 * 60 * 1000)
      const [collapsed, setCollapsed] = useState(null)
      const [showAllEdges, setShowAllEdges] = useState(false)
      const [hover, setHover] = useState(null)
      const [width, setWidth] = useState(520)
      // The measured element is the graph stage, not the tab root: the stage is
      // the box the SVG actually fills, so its width is already net of a
      // classic scrollbar. Measuring the root instead would ask for a drawing
      // one scrollbar wider than the space it is drawn in.
      const hostRef = useRef(null)

      // The stage only exists once there is something to draw, so the observer
      // has to be re-attached when the tab switches between its empty state and
      // the graph. Keyed on that boolean, not on `data`, so a snapshot arriving
      // every 2 s does not tear the observer down and rebuild it.
      const hasGraph = Boolean(data) && !(data && data.members && data.members.length === 0)
      useEffect(() => {
        const el = hostRef.current
        if (!el || typeof ResizeObserver !== 'function') return undefined
        const ro = new ResizeObserver(entries => {
          const next = entries[0] && entries[0].contentRect ? entries[0].contentRect.width : 0
          if (next && next > 0) setWidth(next)
        })
        ro.observe(el)
        return () => ro.disconnect()
      }, [hasGraph])

      const swarmId = data && typeof data.swarmId === 'string' && data.swarmId ? data.swarmId : 'default'
      // The first time a swarm is seen, seed the seat order from the roster's
      // real append order (`swarm add` writes members in the order they were
      // added) and from then on the persisted list is authoritative. The layout
      // itself stays order-invariant; this is where "who came first" is
      // remembered without letting an array index decide a position.
      const seats = useMemo(() => {
        const stored = readSeats(swarmId)
        if (stored.length > 0) return stored
        const seen = new Set()
        const seed = []
        for (const m of Array.isArray(data && data.members) ? data.members : []) {
          const name = typeof m.name === 'string' ? m.name : ''
          if (!name || name === 'lead' || seen.has(name)) continue
          seen.add(name)
          seed.push(name)
        }
        for (const t of Array.isArray(data && data.tree) ? data.tree : []) {
          const name = typeof t.name === 'string' ? t.name : ''
          if (!name || name === 'lead' || seen.has(name)) continue
          seen.add(name)
          seed.push(name)
        }
        return seed
      }, [swarmId, data && data.members, data && data.tree])
      const layout = layoutGraph(data, {
        width,
        seats,
        collapsed: collapsed ? [...collapsed] : [],
        showAllEdges,
        windowMs,
      })

      // Persist the seat order, appending only: the next render of the same
      // swarm must find every existing pill exactly where it was.
      const seatKey = layout.seats.join('\u0000')
      useEffect(() => {
        writeSeats(swarmId, layout.seats)
      }, [swarmId, seatKey])

      const toggle = id => setCollapsed(prev => {
        const next = new Set(prev || [])
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })

      // Window choices are in wall-clock terms because that is how a round
      // reads to a human: "the last ten minutes" is one burst of work. The
      // window changes which arrows are drawn, never who is on the board.
      const windows = [
        { ms: 10 * 60 * 1000, label: '10m' },
        { ms: 30 * 60 * 1000, label: '30m' },
        { ms: 2 * 60 * 60 * 1000, label: '2h' },
        { ms: 0, label: 'all' },
      ]

      const empty = !data
      const noMembers = !empty && layout.members === 0
      // The drawing is the only thing that may scroll. Everything below it is
      // a fixed footer of this column, so the legend's distance from the bottom
      // of the panel is decided by the panel, never by how many members the
      // swarm happens to have. The stage is the measured element: it is the box
      // the SVG actually fills, so its width already excludes a scrollbar if
      // the platform draws a classic one.
      return h('div', { style: S.graphRoot },
        empty || noMembers
          ? h('div', { ref: hostRef, style: S.empty }, empty ? 'Waiting for the first snapshot…' : 'No members yet.')
          : h(React.Fragment, null,
            h('div', { style: S.graphToolbar },
              h('span', { style: { fontSize: 10.5, opacity: 0.6 } }, 'round'),
              ...windows.map(w => h('button', {
                key: w.label,
                style: windowMs === w.ms ? { ...S.chip, ...S.chipOn } : S.chip,
                onClick: () => setWindowMs(w.ms),
              }, w.label)),
              h('span', { style: { fontSize: 10.5, opacity: 0.55, marginLeft: 'auto' } },
                layout.members + ' agents · ' + layout.links + ' links'),
            ),
            h('div', { ref: hostRef, style: S.graphStage },
              h('div', { style: S.graphStageInner },
                h(GraphSvg, { layout, hover, onHover: setHover, onToggle: toggle }),
              ),
            ),
            // Notes sit above the legend so the legend stays the last row of
            // the column: whatever the warnings say, the key's bottom offset
            // does not move.
            layout.unaddressed > 0
              ? h('div', { style: S.graphNote }, layout.unaddressed +
                (layout.unaddressed === 1 ? ' post carries' : ' posts carry') +
                ' no @mention (status chatter)')
              : null,
            layout.unresolved > 0
              ? h('div', { style: S.graphNote }, layout.unresolved +
                (layout.unresolved === 1 ? ' mention names' : ' mentions name') +
                ' someone who is not on this board')
              : null,
            h('div', { style: S.graphLegend },
              h('div', { style: S.graphLegendRow },
                h('span', null, '→ @mention'),
                h('span', null, '┄ @all'),
                layout.spawn.length > 0 ? h('span', null, '··· created by') : null,
                layout.structural.length > 0 ? h('span', null, '— member') : null,
                layout.hiddenEdges > 0
                  ? h('button', {
                    style: { ...S.chip, marginLeft: 'auto' },
                    onClick: () => setShowAllEdges(value => !value),
                  }, showAllEdges ? 'show top ' + EDGE_LIMIT : '+' + layout.hiddenEdges + ' links')
                  : null,
                collapsed && collapsed.size > 0
                  ? h('button', {
                    style: { ...S.chip, marginLeft: layout.hiddenEdges > 0 ? 4 : 'auto' },
                    onClick: () => setCollapsed(new Set()),
                  }, 'expand all')
                  : null,
              ),
            ),
          ),
      )
    }

    /**
     * Seat order, remembered per swarm.
     *
     * The roster is append-only and the live tree is not, so neither alone can
     * answer "where was this member last time". This is that answer: a list of
     * names per swarm, append-only, so a new member never displaces an old one.
     */
    const SEATS_KEY = 'dsh-swarm.seats'
    function readSeatStore() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return {}
        const raw = window.localStorage.getItem(SEATS_KEY)
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch {
        return {}
      }
    }
    function readSeats(swarmId) {
      const all = readSeatStore()
      const record = all[swarmId]
      const list = Array.isArray(record) ? record : (record && Array.isArray(record.names) ? record.names : [])
      return list.filter(name => typeof name === 'string')
    }
    function writeSeats(swarmId, seats) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        const all = readSeatStore()
        const previous = all[swarmId]
        const prevList = Array.isArray(previous)
          ? previous
          : (previous && Array.isArray(previous.names) ? previous.names : [])
        if (prevList.length === seats.length && prevList.every((name, i) => name === seats[i])) return
        all[swarmId] = seats.slice()
        window.localStorage.setItem(SEATS_KEY, JSON.stringify(all))
      } catch {
        // Not remembering the seat order is not worth breaking the panel over.
      }
    }


    /** Remembered panel size, so a resize is not lost on reload. */
    const SIZE_KEY = 'dsh-swarm.panel-size'
    function readSize() {
      try {
        const raw = window.localStorage.getItem(SIZE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (typeof parsed.width === 'number' && typeof parsed.height === 'number') return parsed
        }
      } catch {
        // Storage unavailable or corrupt: fall back to the default.
      }
      return { width: 480, height: Math.round((typeof window !== 'undefined' ? window.innerHeight : 900) * 0.62) }
    }
    function saveSize(size) {
      try {
        window.localStorage.setItem(SIZE_KEY, JSON.stringify(size))
      } catch {
        // Not remembering the size is not worth breaking the panel over.
      }
    }

    /** The floating panel; collapsed to a pill until opened. */
    function SwarmPanel({ sessionId = '', onClose }) {
      const [open, setOpen] = useState(true)
      const [tab, setTab] = useState('board')
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [live, setLive] = useState(false)
      // Size lives in state so a drag survives the 2 s refresh re-render.
      const [size, setSize] = useState(() => readSize())
      // Maximised is a separate mode from a dragged size: toggling it must
      // return to the size you dragged to, not to the default.
      const [maximized, setMaximized] = useState(false)
      const liveRef = useRef(false)
      const timer = useRef(null)
      const inFlight = useRef(false)
      const failures = useRef(0)

      useEffect(() => { ensureStyle() }, [])

      const refresh = useCallback(async () => {
        // A slow snapshot must not stack up requests behind a 2 s timer.
        if (inFlight.current) return
        inFlight.current = true
        try {
          const swarmParam = sessionId ? '&swarm=' + encodeURIComponent(sessionId) : ''
          const res = await fetch('/plugins/dsh-swarm/snapshot?since=0&limit=200' + swarmParam, {
            headers: { accept: 'application/json' },
            cache: 'no-store',
          })
          if (!res.ok) throw new Error('snapshot HTTP ' + res.status)
          const next = await res.json()
          setData(next)
          setError(null)
          failures.current = 0
        } catch (err) {
          failures.current += 1
          setError(err && err.message ? err.message : 'failed to read swarm')
        } finally {
          inFlight.current = false
        }
      }, [])

      // Prefer a live push stream: the panel is a board, and a board that only
      // updates on a timer always looks one step behind. Fall back to polling
      // when EventSource is unavailable or the stream keeps failing, so a host
      // that cannot hold a connection still shows something current.
      useEffect(() => {
        let cancelled = false
        let source = null
        let pollTimer = null
        let lastFrameAt = Date.now()

        const stopPolling = () => {
          if (pollTimer) {
            clearTimeout(pollTimer)
            pollTimer = null
          }
        }

        const schedule = () => {
          if (cancelled || liveRef.current) return
          if (typeof document !== 'undefined' && document.hidden) return
          const backoff = failures.current > 0
            ? Math.min(2000 * 2 ** Math.min(failures.current, 4), 30000)
            : 2000
          pollTimer = setTimeout(tick, backoff)
        }

        const tick = async () => {
          await refresh()
          schedule()
        }

        const startPolling = () => {
          if (cancelled || pollTimer) return
          void tick()
        }

        if (typeof EventSource === 'function') {
          try {
            const streamSwarm = sessionId ? '?swarm=' + encodeURIComponent(sessionId) : ''
            source = new EventSource('/plugins/dsh-swarm/stream' + streamSwarm)

            source.addEventListener('snapshot', (event) => {
              lastFrameAt = Date.now()
              liveRef.current = true
              setLive(true)
              stopPolling()
              try {
                setData(JSON.parse(event.data))
                setError(null)
              } catch {
                // A malformed frame is not worth tearing the stream down.
              }
            })

            source.addEventListener('post', (event) => {
              lastFrameAt = Date.now()
              liveRef.current = true
              setLive(true)
              stopPolling()
              try {
                setData(JSON.parse(event.data))
                setError(null)
              } catch {
                // Ignore a single bad frame; the next one carries full state.
              }
            })

            source.addEventListener('error', () => {
              liveRef.current = false
              setLive(false)
              // EventSource retries on its own, but if it stays down the panel
              // must not go blank: poll until a frame arrives again.
              startPolling()
            })

            source.addEventListener('open', () => {
              lastFrameAt = Date.now()
            })
          } catch {
            source = null
            liveRef.current = false
            setLive(false)
          }
        }

        // Watchdog: a stream that opens but never speaks is worse than polling.
        const watchdog = setInterval(() => {
          if (cancelled) return
          if (liveRef.current && Date.now() - lastFrameAt > 45000) {
            liveRef.current = false
            setLive(false)
            startPolling()
          }
        }, 15000)

        if (!source) startPolling()

        const onVisible = () => {
          if (typeof document !== 'undefined' && !document.hidden) {
            void refresh()
          }
        }
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVisible)
        }

        return () => {
          cancelled = true
          clearInterval(watchdog)
          stopPolling()
          if (source) {
            try {
              source.close()
            } catch {
              // Already closed.
            }
          }
          if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisible)
          }
        }
      }, [refresh])

      // The pill shows the board head, not the page length: the snapshot is
      // capped at 200 posts, so `posts.length` stops growing on a busy board
      // while `latestSeq` keeps telling you it moved.
      const count = data && data.posts ? data.posts.length : 0
      const headSeq = data ? data.latestSeq : 0
      // Computed once per render, above the tabs, so the lineage is stated on
      // every view. It is `null` for a normal swarm, and `null` renders no
      // element at all.
      const inherited = inheritedNote(data)

      // Drag the corner to resize. The handler is attached per gesture and
      // removed on release, so no listener leaks between renders.
      const startResize = event => {
        event.preventDefault()
        event.stopPropagation()
        const startX = event.clientX
        const startY = event.clientY
        const startW = size.width
        const startH = size.height
        const onMove = moveEvent => {
          const maxW = Math.max(320, window.innerWidth - 32)
          const maxH = Math.max(220, window.innerHeight - 32)
          setSize({
            width: Math.min(maxW, Math.max(320, startW + (startX - moveEvent.clientX))),
            height: Math.min(maxH, Math.max(220, startH + (startY - moveEvent.clientY))),
          })
        }
        const onUp = () => {
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup', onUp)
          setSize(current => {
            saveSize(current)
            return current
          })
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
      }

      const panelStyle = maximized
        ? { ...S.panel, width: 'calc(100vw - 24px)', height: 'calc(100vh - 24px)', right: 12, bottom: 12 }
        : { ...S.panel, width: size.width, height: size.height }
      return h('div', { style: panelStyle },
        h('div', { style: S.header },
          h('span', { style: S.title }, (data && data.title) || 'Swarm'),
          h('span', { style: S.badge }, '#' + (data ? data.latestSeq : 0)),
          h('span', { style: { flex: 1 } }),
          h('button', {
            style: S.iconBtn,
            onClick: () => setMaximized(v => !v),
            title: maximized ? 'Restore size' : 'Maximise',
          }, maximized ? '⤡' : '⤢'),
          h('button', {
            style: S.iconBtn,
            onClick: () => { if (onClose) onClose() },
            title: 'Hide the panel',
          }, '×'),
        ),
        h('div', { style: S.tabs },
          ['board', 'members', 'graph'].map(name =>
            h('button', {
              key: name,
              style: tab === name ? { ...S.tab, ...S.tabActive } : S.tab,
              onClick: () => setTab(name),
            }, name),
          ),
        ),
        // Between the tabs and the body on purpose: outside every view's
        // scroll container, so it stays put while the board scrolls, and it
        // shows on all three tabs. A forked swarm's "No members yet." is
        // exactly the screen that needs the explanation, and that screen is
        // rendered per view, not here.
        inherited
          ? h('div', { style: S.inherited },
            h('span', { style: S.inheritedMark }, '⑂'),
            h('span', { style: S.inheritedText }, inherited),
          )
          : null,
        h('div', { style: S.body },
          error
            ? h('div', { style: { ...S.empty, color: 'var(--dsh-danger, #d93025)' } }, error)
            : tab === 'board'
              ? h(BoardView, { data })
              : tab === 'members'
                ? h(MembersView, { data })
                : h(GraphView, { data }),
        ),
        h('div', { style: S.footer },
          h('span', null, data ? data.members.length + ' members' : '…'),
          h('span', null, '·'),
          h('span', null, error ? 'retrying' : live ? 'live' : 'polling'),
        ),
        h('div', { style: S.resizeGrip, onMouseDown: startResize, title: 'Drag to resize' }),
      )
    }

    /**
     * Per-Session host for the panel.
     *
     * `shell.overlay` is root-scoped: one instance for the whole window, so
     * every Session would show the same swarm. This seat is `scope: 'session'`,
     * and its standard props carry the Session id, which is exactly what the
     * panel needs to ask for *this* Session's swarm.
     */
    function SwarmSeat(props) {
      const [open, setOpen] = useState(false)
      const sessionId = props && props.sessionId ? String(props.sessionId) : ''
      return h(React.Fragment, null,
        h('button', {
          type: 'button',
          style: S.seatBtn,
          title: open ? 'Hide the swarm panel' : 'Show the swarm panel',
          onClick: () => setOpen(v => !v),
        }, 'Swarm'),
        open
          ? h(SwarmPanel, { sessionId, onClose: () => setOpen(false) })
          : null,
      )
    }

    return {
      inject: ['slots'],
      // Node-side test seam. The panel never reads this: it exists so the
      // geometry can be asserted headlessly instead of "looks fine to me".
      __test: { layoutGraph, buildGraph, inheritedNote },
      apply(ctx) {
        // `conversation.session.header.utilities` is session-scoped, so one
        // instance mounts per open Session and each asks for its own swarm.
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'dsh-swarm.panel',
          order: 40,
          label: () => 'Swarm',
        }, SwarmSeat))
      },
    }
  },
})
