/** `@mention` parsing and wake-up decisions for the swarm board. */

/** DSH subagent name rule: lowercase, hyphens/digits, 1-32 chars. */
const MEMBER_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/

/** Reserved names: "lead" is the root agent; "all" is the @all broadcast word. */
const RESERVED_MEMBER_NAMES = new Set(['lead', 'all'])

/**
 * Whether `value` is a valid DSH subagent name. Names like "Parser" or
 * "Alice" never bind to a real subagent (subagent names are all lowercase),
 * "lead" is reserved for the root agent, and "all" is the broadcast word of
 * `@all` — a member so named could never be addressed individually.
 * @param {string} value
 * @returns {boolean}
 */
export function isValidMemberName(value) {
  return (
    typeof value === 'string' &&
    MEMBER_NAME_RE.test(value) &&
    !RESERVED_MEMBER_NAMES.has(value)
  )
}

/** A URL scheme prefix at the start of a token, e.g. `https://`, `ftp://`, `mailto:`. */
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

/**
 * Matches `@name` where name is a swarm member name. `@@` escapes a literal `@`.
 *
 * A `/` before the `@` disqualifies it: that `@` sits inside a path or a bare
 * URL (`src/@all/file`, `example.com/@all`), where the text is an address, not
 * an addressee. Waking a member because a file path contains its name would be
 * a false positive with no upside. `@reviewer/checker` still parses, because
 * the `/` there follows the name rather than preceding the `@`.
 */
const MENTION_RE = /(^|[^@\w/])@([a-zA-Z0-9_-]+)/g

/**
 * Placeholder replacing stripped inert text. It is not `@`, not `\w`, not
 * `_`/`-`, so it severs mention tokens: stripping `` `q` `` out of `@al`q`l`
 * yields `@al\u0000l`, which parses as mention "al", never "all".
 */
const PLACEHOLDER = '\u0000'

/**
 * Strip inert text where mentions must not trigger: fenced code blocks
 * (``` or ~~~) and inline code spans (`...`, ``...``). Quoted or code content
 * has no structural boundary from commands when mentions are re-parsed from
 * raw text, so the same rule as GitHub/Slack applies: mentions only fire in
 * prose. Implemented as a line-oriented state machine so nested cases (inline
 * code inside a fence, runs of backticks) stay correct.
 *
 * Stripped regions become NUL placeholders (see PLACEHOLDER) so positions do
 * not collapse and adjacent prose never fuses into a new mention. The fence
 * state records the opening run length N (>=3 ticks/tilde): only a later line
 * starting with >=N of the same character closes it, so a 3-tick line inside
 * a 4-tick fence stays inert; text after the closing run is prose again.
 * Inside an inline code span, a run of N backticks opened is closed by the
 * next run of exactly N backticks on the same line; an unclosed span makes
 * the rest of the line inert (conservative).
 *
 * Bare http(s) URLs are also inert: a URL runs from the scheme to the first
 * whitespace, end of line, or one of `< > " \``. The `@@` escape is untouched
 * because a URL never starts mid-token.
 *
 * @param {string} text
 * @returns {string} text with inert regions replaced by NUL placeholders
 *   (newlines kept)
 */
export function stripMentionInertText(text) {
  if (typeof text !== 'string') return ''
  return stripInert(text).replace(/\u0000/g, '')
}

/**
 * Core stripper: same rules as stripMentionInertText but emits NUL
 * placeholders, for exact-position mention parsing.
 * @param {string} text
 * @returns {string}
 */
function stripInert(text) {
  // Pass 1: block structure. Blank out fenced code blocks and quote markers,
  // collecting the remaining prose lines into paragraphs.
  const prose = [] // one entry per paragraph: the joined prose text
  let paragraph = []
  let fenceChar = null // null = prose; otherwise '`' or '~'
  let fenceLen = 0 // run length of the opening fence marker

  const flush = () => {
    if (paragraph.length > 0) prose.push(paragraph.join('\n'))
    paragraph = []
  }

  for (const rawLine of text.split('\n')) {
    // A blockquote line is quoted material — somebody else's words — so its
    // whole content is inert, not just the markers. It still has to be
    // recognised as a block, though: `> ``` ` opens a fence and `> @all` must
    // not wake anyone. Inert lines are pushed as blank so a backtick cannot
    // pair across them either.
    const quoted = isQuotedLine(rawLine)
    const line = quoted ? stripQuoteMarkers(rawLine) : rawLine

    if (fenceChar !== null) {
      const run = leadingRun(line, fenceChar)
      if (run >= fenceLen) {
        fenceChar = null
        // Text after the closing run is prose again — unless it was quoted.
        paragraph.push(quoted ? '' : stripUrls(line.slice(run)))
      } else {
        paragraph.push('')
      }
      continue
    }
    const run = leadingRun(line, '`')
    const tildeRun = run === 0 ? leadingRun(line, '~') : 0
    if (run >= 3) {
      fenceChar = '`'
      fenceLen = run
      paragraph.push('')
    } else if (tildeRun >= 3) {
      fenceChar = '~'
      fenceLen = tildeRun
      paragraph.push('')
    } else if (quoted) {
      paragraph.push('')
    } else if (line.trim() === '') {
      // A blank line ends the paragraph, so a backtick cannot pair across it.
      flush()
    } else {
      paragraph.push(stripUrls(line))
    }
  }
  flush()

  // Pass 2: inline code spans. CommonMark resolves these per paragraph and
  // normalises the line break to a space, so a backtick opened on one line
  // pairs with one closed on the next. Stripping per line would leak a
  // mention that the rendered text shows as code.
  return prose.map(stripInlineCode).join('\n\n')
}

/**
 * Whether a line is part of a blockquote (one or more leading `>` markers).
 * @param {string} line
 * @returns {boolean}
 */
function isQuotedLine(line) {
  return /^\s{0,3}>/.test(line)
}

/**
 * Remove blockquote markers (`>`, `>>`, with optional following space) from a
 * line. Quoted text is somebody else's words, so a mention inside it is inert —
 * the same rule as a code block.
 * @param {string} line
 * @returns {string}
 */
function stripQuoteMarkers(line) {
  let out = line
  for (;;) {
    const match = /^\s{0,3}>\s?/.exec(out)
    if (match === null) return out
    out = out.slice(match[0].length)
  }
}

/** Count leading repetitions of `ch` at the start of `line` (after indent). */
function leadingRun(line, ch) {
  const trimmed = line.trimStart()
  let n = 0
  while (trimmed[n] === ch) n++
  return n
}

/**
 * Replace bare http(s) URLs on a single prose line with placeholders. A URL
 * runs from the scheme to the first whitespace, end of line, or one of
 * `< > " \`` (backtick: keeps an inline-code span that starts inside a URL
 * boundary parseable). Everything after `@@` is left alone so the escape
 * keeps working; a URL never starts mid-token, so plain `@name` prose is
 * intact. The placeholder keeps surrounding tokens from fusing.
 * @param {string} line
 * @returns {string}
 */
function stripUrls(line) {
  let out = ''
  let i = 0
  while (i < line.length) {
    // Any scheme-qualified URL, plus a bare `www.` host, is one inert token.
    // Anchoring at the start of a token keeps `mail@@a` and prose `@name`
    // untouched: only text that begins a URL is swallowed.
    const atTokenStart = i === 0 || /\s/.test(line[i - 1]) || '(<['.includes(line[i - 1])
    if (atTokenStart && (URL_SCHEME_RE.test(line.slice(i)) || line.startsWith('www.', i))) {
      let j = i
      while (j < line.length && !/\s/.test(line[j]) && !'<>`"'.includes(line[j])) j++
      out += PLACEHOLDER
      i = j
      continue
    }
    out += line[i]
    i++
  }
  return out
}

/**
 * Replace inline code spans on a single prose line with placeholders.
 * @param {string} line
 * @returns {string}
 */
function stripInlineCode(line) {
  let out = ''
  let i = 0
  while (i < line.length) {
    if (line[i] !== '`') {
      out += line[i]
      i++
      continue
    }
    // Run of N opening backticks; closed by the next run of exactly N.
    let open = 0
    while (line[i + open] === '`') open++
    let j = i + open
    let closed = false
    while (j < line.length) {
      if (line[j] === '`') {
        let run = 0
        while (line[j + run] === '`') run++
        if (run === open) {
          closed = true
          break
        }
        j += run
      } else {
        j++
      }
    }
    // An unclosed backtick run is a literal character in CommonMark, not the
    // start of a code span. Keeping the rest as prose is therefore correct —
    // swallowing it would drop a real @mention that follows a stray backtick.
    if (!closed) return out + line.slice(i)
    out += PLACEHOLDER
    i = j + open
  }
  return out
}

/**
 * Extract mentioned names from post text. Code fences, inline code spans and
 * quoted inert text are stripped first, so `@all` inside a code block or
 * backticks never wakes anyone. `@@` escapes a literal `@`.
 * `@all` is kept as-is; the caller expands it.
 * @param {string} text
 * @returns {string[]} unique names in first-appearance order
 */
export function parseMentions(text) {
  const seen = new Set()
  const out = []
  const stripped = stripInert(text)
  MENTION_RE.lastIndex = 0
  let m
  while ((m = MENTION_RE.exec(stripped)) !== null) {
    // A mention whose token abuts stripped text on the name side was fused
    // by the strip (`@al`q`l`); the boundary is a guess, so stay silent
    // rather than wake a member that was never cleanly named.
    const end = m.index + m[0].length
    if (stripped[end] === PLACEHOLDER && /[a-zA-Z0-9_-]/.test(stripped[end + 1] ?? '')) continue
    const name = m[2]
    if (seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/**
 * Expand `@all` and drop names that are not live members.
 * @param {readonly string[]} mentions
 * @param {readonly string[]} memberNames live member names
 * @returns {{ resolved: string[], unresolved: string[] }}
 */
export function resolveMentions(mentions, memberNames) {
  const live = new Set(memberNames)
  const resolved = new Set()
  const unresolved = []
  for (const name of mentions) {
    if (name === 'all') {
      for (const n of memberNames) resolved.add(n)
      continue
    }
    if (live.has(name)) resolved.add(name)
    else unresolved.push(name)
  }
  return { resolved: [...resolved], unresolved }
}

/**
 * Decide whether a member should be woken by a post.
 *
 * `mentions` members wake only when named or when `@all` is used.
 * `anything` members wake for every post. A killed member never wakes.
 *
 * @param {import('./types.js').MemberRecord} member
 * @param {import('./types.js').PostRecord} post
 * @param {boolean} allNamed whether the post contained `@all`
 * @returns {boolean}
 */
export function shouldWake(member, post, allNamed) {
  if (member.killed) return false
  if (member.wakeMode === 'anything') return true
  if (allNamed) return true
  return post.mentions.includes(member.name)
}

/** Recognize the completion marker that separates finished tasks from progress. */
export function hasDoneTag(text) {
  return /\[done\]/i.test(text)
}

/** Recognize the stall marker the monitor posts. */
export function hasStallTag(text) {
  return /\[stall\]/i.test(text)
}
