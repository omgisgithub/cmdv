import * as chrono from 'chrono-node'
import { airlockRedact } from './airlock'
import type {
  ClipId,
  ClipRecord,
  EntityDigest,
  EntitySpan,
  GitHubIssueRef,
  ParsedBudget,
  ParsedClip,
  ParsedCurl,
  ParsedDeadline,
  ParsedTable,
} from './types'

const GH_FULL_URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d+)/gi
const GH_SHORT_REF_RE = /\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)\b/g
const GH_BARE_ISSUE_RE = /(?:^|[\s(])#(\d{1,6})\b/g
const BUDGET_RE = /\b(?:budget(?:'s| is|:)?\s*|cap\s*|est\.?\s*|limit\s*|for\s+)?(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minutes)\b/gi
const CRON_RE = /(?:^|\s)((?:\*|\d+(?:[/-]\d+)?(?:,\d+)*)\s+(?:\*|\d+(?:[/-]\d+)?(?:,\d+)*)\s+(?:\*|\d+(?:[/-]\d+)?(?:,\d+)*)\s+(?:\*|\d+(?:[/-]\d+)?(?:,\d+)*)\s+(?:\*|\d+(?:[/-]\d+)?(?:,\d+)*))(?=$|\s)/
const COLOR_RE = /#[0-9a-fA-F]{6}\b/g
const MONEY_RE = /(?:(€|\$|£)\s*(\d[\d,]*(?:\.\d{1,2})?))|(?:(\d[\d,]*(?:\.\d{1,2})?)\s*(EUR|USD|GBP|€|\$))/gi
const STACK_FRAME_RE = /at\s+([^\s(]+)\s*\(([^():\n]+):(\d+)(?::\d+)?\)/g
const URL_RE = /https?:\/\/[^\s)>"']+/gi

const TZ_MAP: Record<string, number> = {
  UTC: 0,
  GMT: 0,
  PST: -480,
  PDT: -420,
  EST: -300,
  EDT: -240,
  CST: -360,
  CDT: -300,
  MST: -420,
  CET: 60,
  CEST: 120,
  IST: 330,
  JST: 540,
}

function extractHtmlLinks(html?: string): string[] {
  if (!html) return []
  const urls: string[] = []
  const re = /href=["'](https?:\/\/[^"']+)["']/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    if (m[1]) urls.push(m[1])
  }
  return urls
}

function parseTable(text: string): ParsedTable | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (lines.length < 2) return null

  const tabScore = lines.filter((l) => l.includes('\t')).length
  const pipeScore = lines.filter((l) => l.includes('|')).length
  const commaScore = lines.filter((l) => (l.match(/,/g) ?? []).length >= 2).length

  let delimiter: '\t' | '|' | ',' | null = null
  if (tabScore >= 2) delimiter = '\t'
  else if (pipeScore >= 2) delimiter = '|'
  else if (commaScore >= 2) delimiter = ','
  if (!delimiter) return null

  const splitLine = (line: string): string[] => {
    if (delimiter === '|') {
      return line
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim())
    }
    return line.split(delimiter!).map((c) => c.trim())
  }

  const cleanLines =
    delimiter === '|' ? lines.filter((l) => !/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(l)) : lines
  if (cleanLines.length < 2) return null

  const headerCells = splitLine(cleanLines[0] ?? '')
  if (headerCells.length < 2) return null

  const dataRowsRaw = cleanLines.slice(1).map(splitLine).filter((r) => r.length === headerCells.length)
  if (dataRowsRaw.length < 1) return null

  const colNames = headerCells.map((h, i) => h || `Col${i + 1}`)
  const colTypes: Array<'string' | 'number' | 'date'> = colNames.map((_, ci) => {
    const vals = dataRowsRaw.map((r) => r[ci] ?? '').filter(Boolean)
    const numericCount = vals.filter((v) => /^-?\d+(?:\.\d+)?\s*(?:h|hrs|€|\$|%)?$/i.test(v)).length
    if (vals.length > 0 && numericCount / vals.length >= 0.75) return 'number'
    const dateCount = vals.filter((v) => /^\d{4}-\d{2}-\d{2}$|^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i.test(v)).length
    if (vals.length > 0 && dateCount / vals.length >= 0.75) return 'date'
    return 'string'
  })

  const rows: Array<Record<string, string | number>> = dataRowsRaw.map((cells) => {
    const row: Record<string, string | number> = {}
    colNames.forEach((name, ci) => {
      const raw = cells[ci] ?? ''
      if (colTypes[ci] === 'number') {
        const cleaned = raw.replace(/[^0-9.-]/g, '')
        const n = Number(cleaned)
        row[name] = Number.isFinite(n) ? n : 0
      } else {
        row[name] = raw
      }
    })
    return row
  })

  const numericSums: Record<string, number> = {}
  colNames.forEach((name, ci) => {
    if (colTypes[ci] === 'number') {
      const sum = rows.reduce((acc, r) => acc + (typeof r[name] === 'number' ? (r[name] as number) : 0), 0)
      numericSums[name] = Math.round(sum * 100) / 100
    }
  })

  // Compute local project/task grouped hours for Haiku digest without ever sending raw rows
  const hoursCol = colNames.find((c) => /hour|hrs|^h$/i.test(c)) ?? colNames.find((_, i) => colTypes[i] === 'number')
  const groupCol = colNames.find((c) => /project|repo|client/i.test(c)) ?? colNames.find((c) => /task|item|desc/i.test(c))
  let groupedHours: Record<string, number> | undefined
  if (hoursCol && groupCol) {
    const map: Record<string, number> = {}
    for (const r of rows) {
      const keyRaw = String(r[groupCol] ?? '').toLowerCase()
      const hrs = typeof r[hoursCol] === 'number' ? (r[hoursCol] as number) : 0
      const token = keyRaw.split(/[\s/:#-]+/).find((t) => t.length >= 3) ?? keyRaw
      if (token) {
        map[token] = Math.round(((map[token] ?? 0) + hrs) * 100) / 100
      }
    }
    if (Object.keys(map).length > 0) groupedHours = map
  }

  return {
    columns: colNames.map((name, i) => ({ name, type: colTypes[i] ?? 'string' })),
    rows,
    numericSums,
    groupedHours,
  }
}

function parseCurl(redacted: string, secretRef?: string): ParsedCurl | null {
  if (!/\bcurl\b/i.test(redacted) && !/(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S+/.test(redacted)) {
    return null
  }
  const urlMatch = redacted.match(/https?:\/\/[^\s'"`\\]+/i)
  const methodMatch = redacted.match(/(?:-X|--request)\s+([A-Z]+)|\b(GET|POST|PUT|PATCH|DELETE)\s+(?:https?:\/\/|\/)/i)
  const method = (methodMatch?.[1] ?? methodMatch?.[2] ?? 'GET').toUpperCase()
  let url = urlMatch?.[0] ?? ''
  let host = ''
  let path = '/'
  if (url) {
    try {
      const parsed = new URL(url)
      host = parsed.host
      path = parsed.pathname + parsed.search
    } catch {
      host = url
    }
  } else {
    const pathMatch = redacted.match(/\b(?:GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/)
    if (pathMatch?.[1]) {
      path = pathMatch[1]
      url = path
    }
  }

  const headers: Record<string, string> = {}
  const headerRe = /(?:-H|--header)\s+['"]([^'"]+)['"]/gi
  let hm: RegExpExecArray | null
  while ((hm = headerRe.exec(redacted)) !== null) {
    const idx = hm[1].indexOf(':')
    if (idx > 0) {
      headers[hm[1].slice(0, idx).trim()] = hm[1].slice(idx + 1).trim()
    }
  }

  const statusMatch = redacted.match(/"status"\s*:\s*(\d{3})|\bHTTP\/[\d.]+\s+(\d{3})|\b(401|403|404|422|429|500|502|503)\b/)
  const status = statusMatch ? Number(statusMatch[1] ?? statusMatch[2] ?? statusMatch[3]) : undefined
  const errorCodeMatch = redacted.match(/"error"\s*:\s*"([^"]+)"/)
  const jsonMatch = redacted.match(/\{[^{}]*"(?:error|message|status)"[^{}]*\}/)

  return {
    method,
    url,
    host: host || 'api.endpoint',
    path,
    headers,
    secretRef,
    status,
    errorCode: errorCodeMatch?.[1],
    errorBody: jsonMatch?.[0],
  }
}

export function parseClip(raw: string, clipId: ClipId, html?: string, referenceDate = new Date()): ClipRecord {
  const { redactedText, secrets, vaultMap } = airlockRedact(raw, clipId)
  const spans: EntitySpan[] = []
  const keys = new Set<string>()
  const facts: Array<{ k: string; v: unknown; ref: string }> = []
  let spanSeq = 0

  const addSpan = (kind: EntitySpan['kind'], label: string, start: number, end: number, rawPiece: string, tileHint: string) => {
    if (start < 0 || end <= start) return
    spanSeq += 1
    spans.push({ id: `sp_${spanSeq}`, kind, label, start, end, raw: rawPiece, tileHint })
  }

  // 0. Mark secret spans in redacted text
  const secretTokenRe = /⟦(s\d+):([a-z_]+)⟧/g
  let sm: RegExpExecArray | null
  while ((sm = secretTokenRe.exec(redactedText)) !== null) {
    const sec = secrets.find((s) => s.ref === sm![1])
    addSpan(sec?.kind === 'jwt' ? 'jwt' : 'secret', sec?.label ?? 'Secret sealed', sm.index, sm.index + sm[0].length, sm[0], 'airlock')
    keys.add(`secret:${sm[1]}`)
    if (sec?.kind === 'jwt') {
      facts.push({ k: 'jwt.expired', v: Boolean(sec.expired), ref: `${sm[1]}.expired` })
      if (sec.expIso) facts.push({ k: 'jwt.exp', v: sec.expIso, ref: `${sm[1]}.exp` })
    }
  }

  // 1. GitHub issues (from both text and HTML hrefs!)
  const issues: GitHubIssueRef[] = []
  const seenIssue = new Set<string>()
  const htmlUrls = extractHtmlLinks(html)
  const pushIssue = (owner: string, repo: string, numStr: string, start?: number, end?: number, rawPiece?: string) => {
    const number = Number(numStr)
    const fullRef = `${owner}/${repo}#${number}`
    if (seenIssue.has(fullRef)) return
    seenIssue.add(fullRef)
    issues.push({
      owner,
      repo,
      number,
      fullRef,
      url: `https://github.com/${owner}/${repo}/issues/${number}`,
    })
    keys.add(`repo:${owner.toLowerCase()}/${repo.toLowerCase()}`)
    keys.add(`proj:${repo.toLowerCase()}`)
    keys.add(`issue:${number}`)
    facts.push({ k: 'github.issue', v: fullRef, ref: `issue_${number}` })
    if (start !== undefined && end !== undefined && rawPiece) {
      addSpan('github_issue', fullRef, start, end, rawPiece, 'head')
    }
  }

  GH_FULL_URL_RE.lastIndex = 0
  let gm: RegExpExecArray | null
  while ((gm = GH_FULL_URL_RE.exec(redactedText)) !== null) {
    pushIssue(gm[1], gm[2], gm[3], gm.index, gm.index + gm[0].length, gm[0])
  }
  GH_SHORT_REF_RE.lastIndex = 0
  while ((gm = GH_SHORT_REF_RE.exec(redactedText)) !== null) {
    pushIssue(gm[1], gm[2], gm[3], gm.index, gm.index + gm[0].length, gm[0])
  }
  for (const href of htmlUrls) {
    GH_FULL_URL_RE.lastIndex = 0
    const hm = GH_FULL_URL_RE.exec(href)
    if (hm) pushIssue(hm[1], hm[2], hm[3])
  }
  // Bare #184 when a repo already appeared in the text
  if (issues.length > 0) {
    const defaultRepo = issues[0]
    GH_BARE_ISSUE_RE.lastIndex = 0
    while ((gm = GH_BARE_ISSUE_RE.exec(redactedText)) !== null) {
      const start = gm.index + (gm[0].length - gm[1].length - 1)
      pushIssue(defaultRepo.owner, defaultRepo.repo, gm[1], start, start + gm[1].length + 1, `#${gm[1]}`)
    }
  } else {
    // Capture bare #184 with placeholder repo so follow-up paste like "also needs #184" still detects the issue number!
    GH_BARE_ISSUE_RE.lastIndex = 0
    while ((gm = GH_BARE_ISSUE_RE.exec(redactedText)) !== null) {
      const num = Number(gm[1])
      keys.add(`issue:${num}`)
      const start = gm.index + (gm[0].length - gm[1].length - 1)
      addSpan('github_issue', `#${num}`, start, start + gm[1].length + 1, `#${gm[1]}`, 'head')
      facts.push({ k: 'issue.ref', v: `#${num}`, ref: `issue_${num}` })
    }
  }

  // 2. Table (TSV / CSV / Markdown)
  const table = parseTable(redactedText)
  if (table) {
    addSpan('table', `${table.rows.length} rows`, 0, Math.min(redactedText.length, 48), redactedText.slice(0, 48), 'sheet')
    for (const [col, sum] of Object.entries(table.numericSums)) {
      facts.push({ k: `sum.${col.toLowerCase()}`, v: sum, ref: `data.rows.${col}` })
    }
    if (table.groupedHours) {
      facts.push({ k: 'hours.sum_by_project', v: table.groupedHours, ref: 'data.rows' })
      for (const proj of Object.keys(table.groupedHours)) {
        if (proj.length >= 4) keys.add(`proj:${proj}`)
      }
    }
  }

  // 3. Curl / HTTP error
  const jwtSec = secrets.find((s) => s.kind === 'jwt')
  const curl = parseCurl(redactedText, jwtSec?.ref)
  if (curl) {
    if (curl.host) keys.add(`host:${curl.host.toLowerCase()}`)
    const pathSlug = curl.path.split('/').filter(Boolean).pop()?.toLowerCase()
    if (pathSlug && pathSlug.length >= 4) keys.add(`proj:${pathSlug}`)
    facts.push({ k: 'http.endpoint', v: `${curl.method} ${curl.path}`, ref: 'req' })
    if (curl.status) {
      facts.push({ k: 'http.status', v: curl.status, ref: 'req' })
      const stIdx = redactedText.indexOf(String(curl.status))
      if (stIdx >= 0) addSpan('http_error', `${curl.status} ${curl.errorCode ?? ''}`.trim(), stIdx, stIdx + 3, String(curl.status), 'req')
    }
    const curlIdx = redactedText.search(/\bcurl\b/i)
    if (curlIdx >= 0) addSpan('curl', `${curl.method} ${curl.host}`, curlIdx, Math.min(redactedText.length, curlIdx + 32), redactedText.slice(curlIdx, curlIdx + 32), 'req')
  }

  // 4. Deadlines via chrono-node (skip if pure table/curl)
  const deadlines: ParsedDeadline[] = []
  if (!table && !curl) {
    const parsedDates = chrono.parse(redactedText, referenceDate, { forwardDate: true })
    for (const res of parsedDates.slice(0, 2)) {
      const textPiece = res.text.trim()
      if (textPiece.length < 3 || /^\d+$/.test(textPiece)) continue
      // Normalize timezone if explicit abbreviation was present
      let dt = res.start.date()
      const tzMatch = textPiece.match(/\b(UTC|GMT|PST|PDT|EST|EDT|CST|CDT|MST|CET|CEST|IST|JST)\b/i)
      if (tzMatch && !res.start.isCertain('timezoneOffset')) {
        const offsetMin = TZ_MAP[tzMatch[1].toUpperCase()]
        if (offsetMin !== undefined) {
          const y = res.start.get('year') ?? referenceDate.getUTCFullYear()
          const mo = (res.start.get('month') ?? referenceDate.getUTCMonth() + 1) - 1
          const d = res.start.get('day') ?? referenceDate.getUTCDate()
          const h = res.start.get('hour') ?? 12
          const mi = res.start.get('minute') ?? 0
          dt = new Date(Date.UTC(y, mo, d, h, mi) - offsetMin * 60_000)
        }
      }
      const iso = dt.toISOString()
      deadlines.push({ iso, label: textPiece, raw: textPiece })
      addSpan('deadline', textPiece, res.index, res.index + res.text.length, res.text, 'due')
      facts.push({ k: 'deadline.iso', v: iso, ref: 'due' })
    }
  }

  // 5. Budgets / durations
  const budgets: ParsedBudget[] = []
  if (!table) {
    BUDGET_RE.lastIndex = 0
    let bm: RegExpExecArray | null
    while ((bm = BUDGET_RE.exec(redactedText)) !== null) {
      const num = Number(bm[1])
      const unit = bm[2].toLowerCase()
      if (!Number.isFinite(num) || num <= 0) continue
      const isHours = unit.startsWith('h')
      const seconds = Math.round(isHours ? num * 3600 : num * 60)
      const hours = Math.round((seconds / 3600) * 100) / 100
      const label = isHours ? `${num}h` : `${num}m`
      budgets.push({ seconds, hours, label })
      addSpan('budget', label, bm.index, bm.index + bm[0].length, bm[0], 'work')
      facts.push({ k: 'budget.hours', v: hours, ref: 'work' })
    }
  }

  // 6. Cron
  let cron: string | null = null
  const cm = redactedText.match(CRON_RE)
  if (cm?.[1]) {
    cron = cm[1].trim()
    const idx = redactedText.indexOf(cron)
    addSpan('cron', cron, idx, idx + cron.length, cron, 'cron')
    facts.push({ k: 'cron.expr', v: cron, ref: 'cron' })
  }

  // 7. Colors
  const colors = Array.from(new Set(redactedText.match(COLOR_RE) ?? []))
  if (colors.length >= 2) {
    for (const c of colors.slice(0, 6)) {
      const idx = redactedText.indexOf(c)
      if (idx >= 0) addSpan('color', c, idx, idx + c.length, c, 'palette')
    }
    facts.push({ k: 'colors', v: colors, ref: 'palette' })
  }

  // 8. Money
  const money: Array<{ amount: number; currency: string; raw: string }> = []
  MONEY_RE.lastIndex = 0
  let mm: RegExpExecArray | null
  while ((mm = MONEY_RE.exec(redactedText)) !== null) {
    const sym = (mm[1] ?? mm[4] ?? '$').toUpperCase()
    const currency = sym === '€' || sym === 'EUR' ? 'EUR' : sym === '£' || sym === 'GBP' ? 'GBP' : 'USD'
    const amount = Number((mm[2] ?? mm[3] ?? '0').replace(/,/g, ''))
    if (Number.isFinite(amount) && amount > 0) {
      money.push({ amount, currency, raw: mm[0] })
      facts.push({ k: 'money', v: `${amount} ${currency}`, ref: 'total' })
    }
  }

  // 9. Stack trace frames
  const stackFrames: Array<{ fn: string; file: string; line: number }> = []
  STACK_FRAME_RE.lastIndex = 0
  let stm: RegExpExecArray | null
  while ((stm = STACK_FRAME_RE.exec(redactedText)) !== null) {
    stackFrames.push({ fn: stm[1], file: stm[2], line: Number(stm[3]) })
    const fileSlug = stm[2].split('/').pop()?.replace(/\.\w+$/, '').toLowerCase()
    if (fileSlug && fileSlug.length >= 4) keys.add(`proj:${fileSlug}`)
  }
  if (stackFrames.length > 0) {
    facts.push({ k: 'stack.top', v: `${stackFrames[0].fn} (${stackFrames[0].file}:${stackFrames[0].line})`, ref: 'trace' })
  }

  // 10. URLs
  const urls = Array.from(new Set([...(redactedText.match(URL_RE) ?? []), ...htmlUrls]))

  // Detect project keyword hints in plain text (e.g., "checkout", "invoice", "retainer")
  const domainTokens = redactedText.toLowerCase().match(/\b(?:checkout|billing|invoices?|auth|oauth|streaming|retainer|onboarding)\b/g)
  if (domainTokens) {
    for (const tok of domainTokens) keys.add(`proj:${tok.replace(/s$/, '')}`)
  }

  // Determine primary digest kind
  let kind: EntityDigest['kind'] = 'text'
  if (secrets.length > 0 || curl) kind = 'airlock'
  else if (table) kind = 'timesheet'
  else if (issues.length > 0 || (deadlines.length > 0 && budgets.length > 0)) kind = 'issue'
  else if (stackFrames.length > 0) kind = 'log'
  else if (cron) kind = 'cron'
  else if (colors.length >= 2) kind = 'palette'
  else if (/\b(?:client|retainer|usd|eur|discount|invoice|deadline|update)\b/i.test(redactedText)) kind = 'email'

  // Deduplicate & sort spans
  spans.sort((a, b) => a.start - b.start)

  const parsed: ParsedClip = {
    redactedText,
    kind,
    spans,
    issues,
    deadlines,
    budgets,
    table,
    curl,
    secrets,
    cron,
    colors,
    money,
    stackFrames,
    urls,
    keys: Array.from(keys),
    facts: facts.slice(0, 12),
  }

  const record: ClipRecord = {
    id: clipId,
    at: Date.now(),
    raw,
    html,
    redactedText,
    parsed,
    secrets: vaultMap,
  }
  return record
}
