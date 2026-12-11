// GENERATED from cmdv-engine/src/cred-context.ts by cmdv-engine/scripts/port-secrets-to-app.mjs. Do not edit here.
/**
 * Credential context.
 *
 * The rules in airlock.ts recognise a secret by its form (a vendor prefix, a PEM block) or by an exact phrase
 * around it ("password: …"). People say the same thing in more ways than any list of phrases holds:
 * "I used … as the password", "type … for the password", "Das Kennwort ist jetzt „…“", a label on one line and the
 * key alone on the next, `--shared-secret …`, `<clave>…</clave>`, a session cookie.
 *
 * This module looks at the neighbourhood instead of the grammar: a line that talks about a password, a key, a token,
 * a cookie or a recovery code, and a made-up-looking string on that line or alone on the next one.
 *
 *   credentialContextHits   what to seal on screen. Careful: a wrong hit turns an ordinary paste into a secrets card.
 *   maskCredentialLines     what to hide in the copy a model reads. Generous: a wrong mask costs the model a word.
 */

export interface ContextHit {
  start: number
  end: number
  value: string
  label: string
}

/** Words that announce a credential, matched anywhere, also inside `kanalpasswort`, `sharedSecret`, `bindPassword`. */
const STEM_RE =
  /passw|passphrase|passcode|kennwort|парол|contrase[ñn]|mot de passe|secret|секрет|geheim|token|токен|api[ _-]?key|credential|cookie|session|recovery code|backup code|wiederherstellungscode|код\p{L}* восстановлен/iu
/** Short words that announce a credential only as whole words. */
const WORD_RE = /(?<![\p{L}\p{N}_])(?:keys?|ключ\p{L}{0,3}|clave|pwd|schl[üu]ssel|schluessel)(?![\p{L}\p{N}_])/iu
/** The password family. After one of these even a weak, human-made string counts. */
const PASSWORD_WORD_RE =
  /passw\p{L}*|passphrase|passcode|kennwort\p{L}*|парол\p{L}*|contrase[ñn]as?|mot de passe|(?<![\p{L}\p{N}_])(?:clave|pwd)(?![\p{L}\p{N}_])/iu
/** Lines about public keys, fingerprints, checksums, commits and samples carry look-alikes, not credentials. */
const NEGATIVE_RE =
  /public|публичн|открыт\p{L}+ ключ|öffentlich|fingerprint|отпечат|fingerabdruck|checksum|контрольн\p{L}+ сумм|prüfsumme|hash|х[еэ]ш|\bsha-?\d|\bmd5\b|digest|integrity|commit|коммит|certificate|сертификат|zertifikat|placeholder|example|sample|пример|beispiel|masked|preview/iu
const QUICK_RE =
  /pass|kennwort|парол|contrase|secret|секрет|geheim|token|токен|key|ключ|clave|pwd|credential|cookie|session|code|schl[üu]ssel|восстановлен/iu

/** Looser words, used for the whole paste: with one of them anywhere, a machine-made string anywhere is sealed. */
const BROAD_RE =
  /pass|psk|\bdsn\b|identified by|credential|secret|секрет|token|токен|парол|kennwort|contrase|geheim|(?<![\p{L}])(?:auth|login|логин|wi-?fi|wpa|vpn)(?![\p{L}])/iu

/** Tool formats that hold a password in a fixed place, whatever the words around them. Group 1 is the password. */
const FORMAT_RES: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /WIFI:(?:[^;\r\n]*;)*?P:((?:\\;|[^;\r\n])+);/g, label: 'wifi password' },
  { re: /(?<![\w/])[\w.-]+:([^@\s:'"]{4,})@(?:tcp|unix|udp)\(/g, label: 'database password' },
  { re: /IDENTIFIED\s+(?:WITH\s+\w+\s+)?BY\s+'([^'\r\n]{4,})'/gi, label: 'database password' },
  { re: /^[\w.*-]+:(?:\d+|\*):[\w*.-]+:[\w*.-]+:(\S+)[ \t]*$/gm, label: 'pgpass password' },
  { re: /^[ \t]*(?:requirepass|masterauth)[ \t]+"?([^\s"]+)/gim, label: 'redis password' },
  { re: /\b(?:lftp|open|ftp)\b[^\r\n]*?\s-u\s+[^\s,]+,(\S+)/g, label: 'ftp password' },
  { re: /\b(?:unzip|zip)\b[^\r\n]*?\s-P\s*["']?([^\s"']+)/g, label: 'archive password' },
  { re: /\b7z[ar]?\b[^\r\n]*?\s-p["']?([^\s"']+)/g, label: 'archive password' },
  { re: /-pass(?:in|out)?\s+pass:(\S+)/g, label: 'passphrase' },
  {
    re: /--[a-z0-9-]*(?:pass(?:word|wd|phrase)?|secret|token|api-?key|psk)(?:=|[ \t]+)["']?([^\s"'$<{-][^\s"']*)/gi,
    label: 'CLI secret',
  },
]

const TOKEN_RE = /[^\s"'“”„‟«»‹›`<>()[\]{},;|]+/gu
/** A word that joins a password said first to the word "password" said after: "used … as the password". */
const JOIN_BEFORE_RE = /^["'”“»`]?\s+(?:as|for|als|comme|como|как|в качестве)\s+(?:\p{L}+\s+){0,3}$/iu
const PREPOSITION_RE = /^(?:for|of|on|to|from|by|in|at|от|для|на|у|из|в|für|von|zum|zur|im|bei|pour|de|del|du|dans|para|en)$/iu
const FILE_EXT_RE =
  /\.(?:json|ya?ml|txt|md|js|ts|tsx|py|rb|go|rs|ini|toml|conf|cfg|log|csv|pdf|zip|png|jpe?g|svg|p12|pem|key|crt|sh|env|xml|html?|ogg|mp[34]|stl)$/i
const UUID_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?::[A-Za-z0-9]{1,8})?$/i

interface Candidate {
  value: string
  at: number
}

/** Strips list marks and sentence punctuation, and takes the value of a glued `name=value` or `name:value`. */
function clean(raw: string, at: number): Candidate | null {
  let value = raw
  let offset = at
  const lead = value.match(/^[—–\-•*>:=¿¡+]+/u)
  if (lead && lead[0].length < value.length) {
    value = value.slice(lead[0].length)
    offset += lead[0].length
  }
  value = value.replace(/[.,:;!?…]+$/u, '')
  const eq = value.indexOf('=')
  if (eq > 0 && eq < value.length - 1 && /^[\p{L}_][\p{L}\p{N}_.-]*$/u.test(value.slice(0, eq))) {
    offset += eq + 1
    value = value.slice(eq + 1)
  } else {
    const colon = value.indexOf(':')
    if (colon > 0 && colon < value.length - 1 && /^[\p{L}_][\p{L}_.-]*$/u.test(value.slice(0, colon))) {
      offset += colon + 1
      value = value.slice(colon + 1)
    }
  }
  return value ? { value, at: offset } : null
}

/** Things with a digit in them that are never a credential: numbers, dates, versions, ticket ids, files, hosts. */
function isOrdinary(v: string, isPlaceholder: (v: string) => boolean): boolean {
  if (v.length < 6 || v.length > 200) return true
  if (!/\d/.test(v) || !/\p{L}/u.test(v)) return true
  if (v.includes('://') || /^www\./i.test(v) || /@[\p{L}\p{N}-]+\.\p{L}{2,}/u.test(v)) return true
  if (/^[$%#~/]|^\.{1,2}\/|^\{\{/.test(v) || /[⟦⟧]/.test(v)) return true
  if (isPlaceholder(v)) return true
  if (/^[\w.-]+\/[\w.-]+[#!]\d+$/.test(v) || /^[A-ZА-ЯЁ][A-ZА-ЯЁ0-9]{1,9}-\d+$/u.test(v)) return true // tracker items
  if (/^v?\d+(?:[.\-:/]\d+)+[a-z]{0,3}\d*$/i.test(v)) return true // versions, dates, times
  if (/^\d+(?:[.,]\d+)?[\p{L}%€$₽]{1,12}$/u.test(v)) return true // 12chars, 15min, 8символов, 100€
  if (/^\p{L}{1,12}[-_.]?\d{1,2}$/u.test(v) && !/\p{Lu}.*\p{Ll}.*\d|\p{Ll}.*\p{Lu}/u.test(v) && v.length < 8) return true // step2, WLAN2
  if (/^[A-Z]{1,5}\d{3,6}$/.test(v)) return true // error codes: TS2345, E0308, CS1061
  if (/^[\w./\\-]+:\d+(?::\d+)?(?::in)?$/.test(v)) return true // file:line, file:line:col
  if (FILE_EXT_RE.test(v)) return true
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?$/.test(v)) return true // host names
  if (/^[a-z]+(?:[_-][a-z0-9]+)+$/.test(v) && (v.match(/\d/g) ?? []).length <= 3) return true // north-rack-2, k12_secret1
  return false
}

/** Made up by a machine: mixed case with digits, a UUID, long hex, or a long single-case string full of digits. */
function isStrong(v: string): boolean {
  if (v.length < 12) return false
  if (UUID_LIKE_RE.test(v) || /^[0-9a-f]{32,}$/i.test(v)) return true
  const lower = /\p{Ll}/u.test(v)
  const upper = /\p{Lu}/u.test(v)
  const digits = (v.match(/\d/g) ?? []).length
  if (lower && upper) return new Set(v).size >= 8
  return v.length >= 20 && digits >= 4 && !/[-_.]/.test(v)
}

/** How many of the letter runs in a string are too short to be a word: `aB3xK9` has four, `getUserById2` has two. */
export function shortPieces(v: string): number {
  let n = 0
  for (const m of v.matchAll(/\p{Lu}?\p{Ll}+|\p{Lu}+(?!\p{Ll})|\p{Lu}/gu)) if (m[0].length <= 2) n += 1
  return n
}

/**
 * Made by a machine, judged with no context at all: letters in both cases with digits, or one case with many digits,
 * and too choppy to be words glued together; or letters alone when they are choppier still. `Utf8JsonReader` and `getUserById2` are not; `hX1zQ8rT5vN2` is.
 */
export function looksMachineMade(v: string): boolean {
  if (v.length < 10) return false
  const digits = (v.match(/\d/g) ?? []).length
  const choppy = shortPieces(v)
  const bothCases = /\p{Ll}/u.test(v) && /\p{Lu}/u.test(v)
  // no digit at all: only letters in both cases that never settle into a word, `eEpUudAhJgMoK`
  if (digits === 0) return bothCases && v.length >= 12 && choppy >= 5
  if (choppy < 3) return false
  return bothCases || (v.length >= 12 && digits >= 3)
}

// The 120 most common letter pairs of English. Words of any Latin-script language are built mostly from these; random letters are not.
const COMMON_PAIRS = new Set(
  'th he in er an re on at en nd ti es or te of ed is it al ar st to nt ng se ha as ou io le ve co me de hi ri ro ic ne ea ra ce li ch ll be ma si om ur ca el ta la ns di fo ho pe ec pr no ct us ac ot il tr ly nc et ut ss so rs un lo wa ge ie wh ee wi em ad ol rt po we na ul ni ts mo ow pa im mi ai sh ir su id os iv ia am fi ci vi pl ig tu ev ld ry mp fe bl ab'.split(' '),
)

/**
 * The wider test, for the last net only: what a model would read, never what is sealed on screen.
 * On top of `looksMachineMade` it judges the letters themselves: in a random string few neighbouring letters make
 * a common pair. A plain word with a number or a version at its end (`backup20261211`, `dogovor2026v2`) is never
 * judged this way, whatever its language; letters alone must also change case inside a run to count.
 */
export function looksMachineMadeLoose(v: string): boolean {
  if (looksMachineMade(v)) return true
  if (v.length < 10 || !/^[A-Za-z0-9]+$/.test(v)) return false
  let pairs = 0
  let common = 0
  for (let i = 0; i + 1 < v.length; i++) {
    const a = v.charCodeAt(i) | 32
    const b = v.charCodeAt(i + 1) | 32
    if (a < 97 || a > 122 || b < 97 || b > 122) continue
    // a capital after a small letter starts a new word: the pair across it says nothing
    if (v.charCodeAt(i) >= 97 && v.charCodeAt(i + 1) <= 90) continue
    pairs += 1
    if (COMMON_PAIRS.has(String.fromCharCode(a, b))) common += 1
  }
  if (pairs < 4) return false
  if (!/\d/.test(v)) return v.length >= 12 && /[a-z][A-Z]/.test(v) && common / pairs < 0.25
  if (/^[A-Za-z]*$/.test(v.replace(/(?:(?:[vVqQ]|rc|RC)?\d+)+$/, ''))) return false
  return common / pairs < 0.4
}

/** A password made of words with capitals inside and no digit: "GlasPerlenSpiel". Counts only after a password word. */
function isCamelSecret(v: string): boolean {
  return v.length >= 10 && v.length <= 40 && /^\p{L}+$/u.test(v) && /\p{Ll}\p{Lu}/u.test(v)
}

/** Made up by a person: a word or two with a number, "kotik2024", "Eichhorn7". Counts only after a password word. */
function isWeak(v: string): boolean {
  if (v.length < 6 || v.length > 24) return false
  return (v.match(/\p{L}/gu) ?? []).length >= 3
}

interface Line {
  text: string
  start: number
}

function splitLines(text: string): Line[] {
  const out: Line[] = []
  let start = 0
  for (const part of text.split('\n')) {
    out.push({ text: part.endsWith('\r') ? part.slice(0, -1) : part, start })
    start += part.length + 1
  }
  return out
}

const announces = (line: string): boolean => STEM_RE.test(line) || WORD_RE.test(line)

/** The body of a line that holds one string and nothing else, list mark and quotes aside. */
function loneToken(line: string): Candidate | null {
  const lead = line.match(/^[\s—–\-•*>"'“„«`]*/u)?.[0].length ?? 0
  const body = line.slice(lead).replace(/["'”“»`\s]+$/u, '')
  if (!body || /\s/.test(body)) return null
  return clean(body, lead)
}

/**
 * Strings to seal because of where they stand. `taken` holds the spans the other rules have already sealed:
 * a label whose value is sealed does not also claim the next line.
 */
export function credentialContextHits(
  text: string,
  taken: ReadonlyArray<{ start: number; end: number }>,
  isPlaceholder: (v: string) => boolean,
): ContextHit[] {
  const hits: ContextHit[] = []
  for (const f of FORMAT_RES) {
    f.re.lastIndex = 0
    for (const m of text.matchAll(f.re)) {
      const value = m[1]
      if (!value || value.length < 4 || isPlaceholder(value)) continue
      const start = m.index + m[0].lastIndexOf(value)
      hits.push({ start, end: start + value.length, value, label: f.label })
    }
  }
  if (!QUICK_RE.test(text) && !BROAD_RE.test(text)) return hits
  const pasteAnnounces = BROAD_RE.test(text) || STEM_RE.test(text) || WORD_RE.test(text)
  const lines = splitLines(text)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (NEGATIVE_RE.test(line.text)) continue
    if (!announces(line.text)) {
      // The paste talks about credentials somewhere else: only a string no person would type is taken from this line.
      if (!pasteAnnounces) continue
      for (const m of line.text.matchAll(TOKEN_RE)) {
        const c = clean(m[0], m.index)
        if (!c || isOrdinary(c.value, isPlaceholder) || !looksMachineMade(c.value)) continue
        if (UUID_LIKE_RE.test(c.value) || /^[0-9a-f]+$/i.test(c.value) || /[/\\]/.test(c.value)) continue
        hits.push({ start: line.start + c.at, end: line.start + c.at + c.value.length, value: c.value, label: 'credential' })
      }
      continue
    }
    const pw = PASSWORD_WORD_RE.exec(line.text)
    const afterPassword = pw ? pw.index + pw[0].length : -1
    const label = pw ? 'password' : 'credential'
    const lineEnd = line.start + line.text.length
    let found = line.text.includes('⟦') || taken.some((t) => t.start < lineEnd && line.start < t.end)
    let previous = ''
    for (const m of line.text.matchAll(TOKEN_RE)) {
      const c = clean(m[0], m.index)
      if (c && pw && c.at >= afterPassword && isCamelSecret(c.value) && !PREPOSITION_RE.test(previous) && !announces(c.value)) {
        hits.push({ start: line.start + c.at, end: line.start + c.at + c.value.length, value: c.value, label })
        found = true
      } else if (c && !isOrdinary(c.value, isPlaceholder)) {
        const after = afterPassword >= 0 && c.at >= afterPassword && !PREPOSITION_RE.test(previous)
        const before = pw !== null && c.at < pw.index && JOIN_BEFORE_RE.test(line.text.slice(c.at + c.value.length, pw.index))
        const weakHere = isWeak(c.value) && (after || before)
        if (isStrong(c.value) || weakHere) {
          hits.push({ start: line.start + c.at, end: line.start + c.at + c.value.length, value: c.value, label })
          found = true
        }
      }
      previous = m[0]
    }
    if (found || i + 1 >= lines.length) continue
    const next = lines[i + 1]
    if (NEGATIVE_RE.test(next.text)) continue
    const c = loneToken(next.text)
    if (!c || isOrdinary(c.value, isPlaceholder)) continue
    if (isStrong(c.value) || (afterPassword >= 0 && isWeak(c.value) && c.value.length >= 8)) {
      hits.push({ start: next.start + c.at, end: next.start + c.at + c.value.length, value: c.value, label })
    }
  }
  return hits
}

const QUOTED_RE = /(["'“„«`])([^\s"'“”„«»`]{4,64})(["'”“»`])/gu

function maskLine(line: string, mask: string, isPlaceholder: (v: string) => boolean): { text: string; masked: boolean } {
  let masked = false
  let out = line.replace(QUOTED_RE, (all, open: string, inner: string, close: string) => {
    if (announces(inner) || /[⟦⟧]/.test(inner) || isPlaceholder(inner) || /^[\p{L}_][\p{L}_]*$/u.test(inner)) return all
    if (!/\d/.test(inner) && !/[^\p{L}\p{N}_-]/u.test(inner) && !/\p{Ll}\p{Lu}/u.test(inner)) return all
    masked = true
    return `${open}${mask}${close}`
  })
  // the tail of a link on such a line is as likely the secret as anything: a webhook, a magic link, a share link
  out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*\/)([A-Za-z0-9_-]{12,})(?=[\s"'<>?#]|$)/g, (_all, head: string) => {
    masked = true
    return head + mask
  })
  const passwordLine = PASSWORD_WORD_RE.test(line)
  out = out.replace(TOKEN_RE, (tok: string) => {
    const c = clean(tok, 0)
    if (!c) return tok
    const camel = passwordLine && c.value.length >= 8 && /^\p{L}+$/u.test(c.value) && /\p{Ll}\p{Lu}/u.test(c.value) && !announces(c.value)
    if (!camel && isOrdinary(c.value, isPlaceholder)) return tok
    masked = true
    return tok.slice(0, c.at) + mask + tok.slice(c.at + c.value.length)
  })
  return { text: out, masked }
}

/**
 * For the copy a model reads: on every line that talks about a credential, hide each string with a digit in it that
 * is not plainly a number, a date, a ticket or a file, and each odd quoted string. When such a line carries nothing
 * to hide, a lone string on the next line goes too.
 */
export function maskCredentialLines(text: string, mask: string, isPlaceholder: (v: string) => boolean): string {
  if (!QUICK_RE.test(text)) return text
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    if (!announces(lines[i])) continue
    const res = maskLine(lines[i], mask, isPlaceholder)
    lines[i] = res.text
    if (res.masked || lines[i].includes('⟦') || i + 1 >= lines.length) continue
    const c = loneToken(lines[i + 1])
    if (!c || c.value.length < 6 || /[⟦⟧]/.test(c.value) || isPlaceholder(c.value)) continue
    if (!/\d/.test(c.value) && c.value.length < 12) continue
    lines[i + 1] = lines[i + 1].slice(0, c.at) + mask + lines[i + 1].slice(c.at + c.value.length)
  }
  return lines.join('\n')
}

const LITERAL_RE = /"((?:[^"\\]|\\.)*)"/g

/**
 * The same for a program: only inside its string literals, so statement names stay intact, and only when one of the
 * literals of the statement talks about a credential. Component names such as `KeyValue` announce nothing.
 */
export function maskCredentialLiterals(program: string, mask: string, isPlaceholder: (v: string) => boolean): string {
  if (!QUICK_RE.test(program)) return program
  return program
    .split('\n')
    .map((line) => {
      let said = false
      for (const m of line.matchAll(LITERAL_RE)) if (announces(m[1])) said = true
      if (!said) return line
      // inside a literal a line break is written as \n: each written line is judged on its own
      return line.replace(LITERAL_RE, (_all, inner: string) => {
        const parts = inner.split('\\n').map((part) => (announces(part) ? maskLine(part, mask, isPlaceholder).text : part))
        return `"${parts.join('\\n')}"`
      })
    })
    .join('\n')
}
