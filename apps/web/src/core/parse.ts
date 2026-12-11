import { airlockRedact } from './airlock'
import { normalizeHex, rgbToHex } from './color'
import { parseCron } from './cron'
import { fitsTimer, readEfforts, readMoments } from './when'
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
  StackFrame,
} from './types'

const GH_FULL_URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d+)/gi
const GH_SHORT_REF_RE = /\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)\b/g
/** "#184", not "#2026-118" (an invoice number) or "#12/3" or "#4.2". */
const GH_BARE_ISSUE_RE = /(?:^|[\s(])#(\d{1,6})\b(?![-/.]?\w)/g
/** "JIRA-2291", "PAY-311": the key of a ticket in a tracker. */
const TICKET_RE = /(?<![\w/#.-])([A-Z][A-Z0-9]{1,9}-\d{1,6})(?![\w-])/g
/** Things written the same way that are not tickets. */
const NOT_A_TICKET_RE =
  /^(?:UTF|ISO|SHA|MD|AES|RSA|COVID|GPT|RFC|IPV|HTTP|TLS|SSL|WCAG|RTX|GTX|PS|MP|ES|ECMA|IEEE|ANSI|DIN|EN|BS|UTC|GMT|FY|CO|US|EU|UK|TOP|WIN|IOS|RX|GT|SD|HD|UHD|USB|PCI|DDR|LTE|WPA|WEP|SOC|SR|AK|MI|CR|BMW|NCC|APOLLO|WD|TI|XPS|RS)-/
/** An amount with its currency, before or after it. The number is read the way it is written: "3,50 €" is three fifty. */
const MONEY_RE = /(?:(€|\$|£)\s?(\d(?:[\d.,\u00a0\u202f]*\d)?))|(?:(\d(?:[\d.,\u00a0\u202f]*\d)?)\s?(EUR|USD|GBP|€|\$|£)(?![\d\w]))/gi
/** A line that states the amount owed: the one amount of an invoice or a receipt that matters. */
const TOTAL_LINE_RE = /\b(?:grand total|total due|amount due|balance due|total|to pay|gesamt(?:betrag|summe)?|summe|betrag|endbetrag|zu zahlen|montant|importe)\b|итого|к оплате|сумма/i
const URL_RE = /https?:\/\/[^\s)>"']+/gi

// ---- cron ---------------------------------------------------------------------------------------
const CRON_NUM = String.raw`(?:\*|\d{1,2}(?:-\d{1,2})?)(?:\/\d{1,2})?`
const CRON_MON = String.raw`(?:\*|(?:\d{1,2}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:-(?:\d{1,2}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))?)(?:\/\d{1,2})?`
const CRON_DOW = String.raw`(?:\*|(?:[0-7]|sun|mon|tue|wed|thu|fri|sat)(?:-(?:[0-7]|sun|mon|tue|wed|thu|fri|sat))?)(?:\/\d)?`
const cronList = (atom: string) => `${atom}(?:,${atom})*`
const CRON_RE = new RegExp(
  String.raw`(?:^|[\s\`'"])(` +
    [cronList(CRON_NUM), cronList(CRON_NUM), cronList(CRON_NUM), cronList(CRON_MON), cronList(CRON_DOW)].join(String.raw`[ \t]+`) +
    String.raw`)(?=$|[\s\`'"])`,
  'im',
)
const CRON_MACRO_RE = /(?:^|[\s`'"])(@(?:yearly|annually|monthly|weekly|daily|midnight|hourly))\b/i

// ---- colours ------------------------------------------------------------------------------------
const HEX_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g
const RGB_RE = /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+[\d.]+%?)?\s*\)/gi

/** Words that come before a colour without naming it. */
const COLOR_FILLER = new Set('is are was and or the to a an of in on with for use uses be as at color colour colors colours bg hex rgb rgba value'.split(' '))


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

// ---- tables -------------------------------------------------------------------------------------
const CURRENCY: Record<string, string> = { '€': '€', eur: '€', $: '$', usd: '$', '£': '£', gbp: '£' }
const DATE_CELL_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$|^\d{1,2}[./]\d{1,2}[./]\d{2,4}$|^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i
const HOURS_NAME_RE = /\b(?:hours?|hrs?)\b|^h$|time spent|duration/i
/** A header that can only mean money. */
const MONEY_NAME_RE = /\b(?:price|prices|cost|costs|fee|fees|paid|payment|expense|expenses|revenue|sales|salary|budget|spend|spent|invoice)\b|цена|стоимость/i
/** A header that means a total of something, money or not. */
const TOTAL_NAME_RE = /\b(?:total|amount|sum|subtotal)\b|сумма|итого/i
const UNIT_PRICE_RE = /\b(?:price|rate|each|unit)\b|цена/i
const QTY_NAME_RE = /^(?:qty|quantity|count|units?|pcs|pieces|amount of|x|кол-?во|шт)\.?$/i
const LABEL_NAME_RE = /project|task|item|name|desc|title|product|category|client|what|service|plan|team|owner/i
const COUNTABLE_NAME_RE = /count|qty|quantity|units?|points|votes|views|users|orders|downloads|stars|steps|calories|km|miles|minutes|visits|clicks|sessions|tickets|commits|lines/i
const SUMMARY_ROW_RE = /^(?:sub-?total|grand total|total|sum|итого)\b/i
const ID_NAME_RE = /^(?:id|#|no\.?|nr\.?|number|year|zip|phone|index|rank)$/i

interface NumberCell {
  n: number
  cur: string
  unit: string
}

/** "€1,200.50", "12,5", "3.25 h", "40%" as a number, with the currency or unit it carries. */
export function readNumberCell(raw: string): NumberCell | null {
  let v = raw.trim()
  if (!v) return null
  let cur = ''
  let unit = ''
  let neg = false
  const pre = v.match(/^(-?)\s*(€|\$|£|EUR|USD|GBP)\s*/i)
  if (pre) {
    neg = pre[1] === '-'
    cur = CURRENCY[pre[2].toLowerCase()] ?? ''
    v = v.slice(pre[0].length)
  }
  const post = v.match(/\s*(€|\$|£|EUR|USD|GBP|%|hours?|hrs?|h)$/i)
  if (post) {
    const u = post[1].toLowerCase()
    if (CURRENCY[u]) cur = CURRENCY[u]
    else unit = u === '%' ? '%' : 'h'
    v = v.slice(0, v.length - post[0].length)
  }
  if (v.startsWith('-')) {
    neg = !neg
    v = v.slice(1)
  }
  let n: number
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(v) || /^\d+(?:\.\d+)?$/.test(v)) n = Number(v.replace(/,/g, ''))
  else if (/^\d{1,3}(?:[.  ]\d{3})+(?:,\d+)?$/.test(v) || /^\d+,\d{1,2}$/.test(v)) n = Number(v.replace(/[.  ]/g, '').replace(',', '.'))
  else return null
  if (!Number.isFinite(n)) return null
  return { n: neg ? -n : n, cur, unit }
}

/** One CSV line into cells, keeping commas that sit inside quotes. */
function splitCsvLine(line: string, sep: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cell += '"'
        i += 1
      } else quoted = !quoted
    } else if (ch === sep && !quoted) {
      cells.push(cell.trim())
      cell = ''
    } else cell += ch
  }
  cells.push(cell.trim())
  return cells
}

/** A header as a field name: letters, digits and underscores only, never starting with a digit. */
function columnKey(name: string, index: number, used: Set<string>): string {
  let key = name.normalize('NFKD').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '')
  if (!key || /^\d/.test(key)) key = `col${index + 1}${key ? `_${key}` : ''}`
  while (used.has(key)) key += '_'
  used.add(key)
  return key
}

const AMOUNT_LINE_RE = /^(?:[-*•]\s+)?(.*?\p{L}.*?)[\s:.–-]+((?:[-+]\s?)?(?:[€$£]\s?)?\d(?:[\d.,\u00a0\u202f]*\d)?(?:\s?(?:€|\$|£|EUR|USD|GBP|eur|usd|gbp))?)$/u

/** Lines of "a thing and its amount" as a two-column table, or null when the lines are not that. */
function splitAmountList(lines: string[]): string[][] | null {
  const body = lines.map((l) => l.trim())
  // A heading over the list ("Einkauf:", "Expenses") is not a row.
  const first = body[0] && !/\d/.test(body[0]) ? 1 : 0
  // A label with numbers of its own ("12h x €95 =", "Due 31 Dec", "IBAN AT61 …") is a bill or a form, not a list.
  const rows = body.slice(first).map((l) => {
    const m = l.match(AMOUNT_LINE_RE)
    return m && !/\d/.test(m[1]) ? m : null
  })
  let hits = rows.filter((m): m is RegExpMatchArray => Boolean(m && readNumberCell(m[2]) !== null))
  // The "Total" line under a list is the sum of the rows, not one more row.
  const last = hits[hits.length - 1]
  if (last && hits.length >= 3 && TOTAL_LINE_RE.test(last[1])) {
    hits = hits.slice(0, -1)
    rows.splice(rows.indexOf(last), 1)
  }
  if (hits.length < 2 || hits.length < rows.length * 0.8) return null
  // Money says so (a currency), or a list of three or more has amounts with cents: "Lunch 14.50". A list of
  // room numbers ("Room 101", "Gate 23") is not a bill.
  const money = hits.some((m) => /[€$£]|\b(?:eur|usd|gbp)\b/i.test(m[2]))
  const cents = hits.length >= 3 && hits.some((m) => /[.,]\d{2}(?:\s|$|[€$£A-Za-z])/.test(`${m[2]} `))
  if (!money && !cents) return null
  // Hours are not an amount: "Design 3,5 h" is a timesheet, which has columns of its own.
  if (hits.some((m) => /\d\s?h$/i.test(m[2]))) return null
  return [['Item', 'Amount'], ...hits.map((m) => [m[1].replace(/[\s:–-]+$/u, '').trim(), m[2].trim()])]
}

function splitRows(text: string): string[][] | null {
  const rawLines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
  if (rawLines.length < 2) return null

  const tabbed = rawLines.filter((l) => l.includes('\t')).length
  if (tabbed >= 2 && tabbed >= rawLines.length * 0.6) {
    return rawLines.filter((l) => l.includes('\t')).map((l) => l.split('\t').map((c) => c.trim()))
  }

  const piped = rawLines.filter((l) => l.includes('|'))
  if (piped.length >= 2 && piped.length >= rawLines.length * 0.8) {
    const rows = piped
      .map((l) => l.trim())
      .filter((l) => !/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(l))
      .map((l) => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()))
    const width = rows[0]?.length ?? 0
    if (width >= 2 && rows.filter((r) => r.length === width).length >= rows.length * 0.8) return rows
  }

  // A list of things with an amount each: "Kaffee 3,50 €", "Taxi 23". The comma in "3,50" is a decimal comma,
  // not a separator: read as CSV, "Kaffee 3,50 €" became "Kaffee 3" and 50.
  const amounts = splitAmountList(rawLines)
  if (amounts) return amounts

  // Comma or semicolon separated: every line must split into the same short cells, or it is prose.
  for (const sep of [';', ',']) {
    const rows = rawLines.map((l) => splitCsvLine(l.trim(), sep))
    const width = rows[0].length
    const sameWidth = rows.filter((r) => r.length === width).length
    const shortHeader = rows[0].every((c) => c.length > 0 && c.length <= 32 && !/[.!?]$/.test(c))
    if (width >= 2 && rows.length >= 3 && sameWidth === rows.length && shortHeader) return rows
  }

  // Columns lined up with spaces, as a terminal prints them.
  const spaced = rawLines.map((l) => l.trim().split(/ {2,}/).map((c) => c.trim()))
  const width = spaced[0].length
  if (width >= 2 && spaced.length >= 3 && spaced.every((r) => r.length === width)) return spaced

  return null
}

function parseTable(text: string): ParsedTable | null {
  const split = splitRows(text)
  if (!split || split.length < 2) return null
  const width = split[0].length
  if (width < 2) return null

  // A first row that already holds numbers or dates is data, not a header.
  const first = split[0]
  const body = split.slice(1)
  const headerless =
    first.some((c) => readNumberCell(c) !== null || DATE_CELL_RE.test(c)) &&
    first.every((c, ci) => {
      const below = body.map((r) => r[ci] ?? '').filter(Boolean)
      const numeric = below.length > 0 && below.every((v) => readNumberCell(v) !== null)
      return numeric ? readNumberCell(c) !== null : true
    })
  const dataRaw = (headerless ? split : body)
    .map((r) => (r.length < width ? [...r, ...Array(width - r.length).fill('')] : r.slice(0, width)))
    .filter((r) => r.some((c) => c !== ''))
  if (dataRaw.length < 1) return null

  const cellsOf = (ci: number) => dataRaw.map((r) => r[ci] ?? '').filter(Boolean)
  const types: Array<'string' | 'number' | 'date'> = first.map((_, ci) => {
    const vals = cellsOf(ci)
    if (vals.length === 0) return 'string'
    if (vals.filter((v) => readNumberCell(v) !== null).length / vals.length >= 0.75) return 'number'
    if (vals.filter((v) => DATE_CELL_RE.test(v)).length / vals.length >= 0.75) return 'date'
    return 'string'
  })

  const usedNames = new Map<string, number>()
  const names = first.map((h, ci) => {
    if (!headerless && h) return h
    const base = types[ci] === 'number' ? 'Value' : types[ci] === 'date' ? 'Date' : 'Item'
    const seen = (usedNames.get(base) ?? 0) + 1
    usedNames.set(base, seen)
    return seen === 1 ? base : `${base} ${seen}`
  })
  const usedKeys = new Set<string>()
  const columns: ParsedTable['columns'] = names.map((name, ci) => ({ name, key: columnKey(name, ci, usedKeys), type: types[ci] }))

  // The currency a column carries, by majority of its cells or by its header.
  const currencyOf = (ci: number): string => {
    const counts = new Map<string, number>()
    for (const v of cellsOf(ci)) {
      const cur = readNumberCell(v)?.cur
      if (cur) counts.set(cur, (counts.get(cur) ?? 0) + 1)
    }
    const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]
    if (top && top[1] >= cellsOf(ci).length / 2) return top[0]
    const inName = names[ci].match(/€|\$|£|\b(?:eur|usd|gbp)\b/i)?.[0].toLowerCase()
    return inName ? (CURRENCY[inName] ?? '') : ''
  }

  let rows: Array<Record<string, string | number>> = dataRaw.map((cells) => {
    const row: Record<string, string | number> = {}
    columns.forEach((col, ci) => {
      const raw = cells[ci] ?? ''
      row[col.key] = col.type === 'number' ? (readNumberCell(raw)?.n ?? 0) : raw
    })
    return row
  })

  const numberIdx = columns.map((c, i) => (c.type === 'number' ? i : -1)).filter((i) => i >= 0)
  const stringIdx = columns.map((c, i) => (c.type === 'string' ? i : -1)).filter((i) => i >= 0)

  const labelIdx = stringIdx.find((i) => LABEL_NAME_RE.test(names[i])) ?? stringIdx[0] ?? (columns[0]?.type === 'number' ? -1 : 0)
  const dateIdx = columns.findIndex((c) => c.type === 'date')

  // A "Total" line at the foot of a pasted table is a sum of the rows above it, not one more row.
  let sampleCells = dataRaw[0] ?? []
  if (labelIdx >= 0 && rows.length > 2) {
    const key = columns[labelIdx].key
    const keep = rows.map((r) => !SUMMARY_ROW_RE.test(String(r[key] ?? '').trim()))
    sampleCells = dataRaw[keep.indexOf(true)] ?? sampleCells
    rows = rows.filter((_, i) => keep[i])
  }
  const sample: Record<string, string> = {}
  columns.forEach((col, ci) => {
    sample[col.key] = sampleCells[ci] ?? ''
  })

  const hoursIdx = numberIdx.find((i) => HOURS_NAME_RE.test(names[i].trim()) || cellsOf(i).every((v) => readNumberCell(v)?.unit === 'h'))
  const qtyIdx = numberIdx.find((i) => QTY_NAME_RE.test(names[i].trim()))
  // Money is a column that says so, by its name or by the currency in its cells.
  const moneyCols = numberIdx.filter((i) => i !== qtyIdx && (MONEY_NAME_RE.test(names[i]) || currencyOf(i) !== ''))
  const totalCols = numberIdx.filter((i) => i !== qtyIdx && TOTAL_NAME_RE.test(names[i]))
  // A line total beats a unit price; a plain "Total" counts as money only next to a money column.
  // A rate next to hours or a quantity is a price, whether or not it carries a currency sign.
  const unitPriceIdx = numberIdx.find((i) => i !== qtyIdx && i !== hoursIdx && UNIT_PRICE_RE.test(names[i]) && !TOTAL_NAME_RE.test(names[i]))
  const priced = moneyCols.length > 0 || unitPriceIdx !== undefined
  const moneyTotalIdx = priced ? (totalCols[0] ?? moneyCols.find((i) => !UNIT_PRICE_RE.test(names[i]))) : undefined
  let moneyIdx = moneyTotalIdx ?? moneyCols[0] ?? (hoursIdx !== undefined || qtyIdx !== undefined ? unitPriceIdx : undefined)
  // What is multiplied by the unit price when no line total was pasted: the quantity, or the hours.
  const countIdx = qtyIdx ?? hoursIdx

  let kind: ParsedTable['kind'] = 'generic'
  let valueIdx = -1
  let currency = ''
  if (hoursIdx !== undefined && moneyIdx === undefined) {
    kind = 'hours'
    valueIdx = hoursIdx
  } else if (moneyIdx !== undefined) {
    kind = 'money'
    currency = currencyOf(moneyIdx) || moneyCols.map(currencyOf).find(Boolean) || ''
    // A quantity and a unit price, with no line total: the line total is worked out here.
    if (countIdx !== undefined && (moneyTotalIdx === undefined || UNIT_PRICE_RE.test(names[moneyIdx]))) {
      const qtyKey = columns[countIdx].key
      const priceKey = columns[moneyIdx].key
      const key = columnKey('Total', columns.length, usedKeys)
      columns.push({ name: 'Total', key, type: 'number', computed: true })
      rows = rows.map((r) => ({ ...r, [key]: Math.round(Number(r[qtyKey] ?? 0) * Number(r[priceKey] ?? 0) * 100) / 100 }))
      moneyIdx = columns.length - 1
    }
    valueIdx = moneyIdx
    // Every column of money in a priced table is shown as money: the prices, the totals, the one worked out here.
    for (const i of new Set([...moneyCols, ...totalCols, unitPriceIdx ?? -1, valueIdx])) {
      if (i >= 0 && columns[i]) columns[i] = { ...columns[i], money: true }
    }
  } else {
    valueIdx = numberIdx.find((i) => !ID_NAME_RE.test(names[i].trim())) ?? -1
  }

  const numericSums: Record<string, number> = {}
  for (const col of columns) {
    if (col.type !== 'number') continue
    const sum = rows.reduce((acc, r) => acc + (typeof r[col.key] === 'number' ? (r[col.key] as number) : 0), 0)
    numericSums[col.key] = Math.round(sum * 100) / 100
  }

  // Hours by project, so the idle pass can link a timesheet to a task without seeing a single row.
  let groupedHours: Record<string, number> | undefined
  let groupKey: string | null = null
  if (kind === 'hours') {
    const hoursKey = columns[valueIdx].key
    const groupCol = columns.find((c) => /project|repo|client/i.test(c.name)) ?? columns.find((c) => /task|item|desc/i.test(c.name))
    if (groupCol) {
      groupKey = groupCol.key
      const map: Record<string, number> = {}
      for (const r of rows) {
        const keyRaw = String(r[groupCol.key] ?? '').toLowerCase()
        const hrs = typeof r[hoursKey] === 'number' ? (r[hoursKey] as number) : 0
        const token = keyRaw.split(/[\s/:#-]+/).find((t) => t.length >= 3) ?? keyRaw
        if (token) map[token] = Math.round(((map[token] ?? 0) + hrs) * 100) / 100
      }
      if (Object.keys(map).length > 0) groupedHours = map
    }
  }

  const valueName = valueIdx >= 0 ? (columns[valueIdx]?.name ?? '') : ''
  // Other columns of money worth a total of their own ("Spent" next to "Budget"), never a unit price.
  const moreCols =
    kind === 'money'
      ? moneyCols.filter((i) => i !== valueIdx && i !== unitPriceIdx && !UNIT_PRICE_RE.test(names[i])).map((i) => columns[i].key).slice(0, 2)
      : []
  return {
    columns,
    rows,
    sample,
    numericSums,
    groupedHours,
    kind,
    valueCol: valueIdx >= 0 ? (columns[valueIdx]?.key ?? null) : null,
    labelCol: labelIdx >= 0 ? (columns[labelIdx]?.key ?? null) : null,
    dateCol: dateIdx >= 0 ? (columns[dateIdx]?.key ?? null) : null,
    groupCol: groupKey,
    moreCols,
    currency,
    summary: COUNTABLE_NAME_RE.test(valueName) || TOTAL_NAME_RE.test(valueName) ? 'sum' : 'avg',
  }
}

// ---- requests -----------------------------------------------------------------------------------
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

// ---- stack traces -------------------------------------------------------------------------------
const NOT_OWN_RE =
  /node_modules|^node:|\bnode:internal|\binternal\/|<anonymous>|\(native\)|site-packages|dist-packages|\/lib\/python|^java\.|^javax\.|^jdk\.|^sun\.|^org\.springframework|^kotlin\.|\.cargo\/registry|\/go\/pkg\/mod|\/usr\/local\/go\/|\/gems\/|webpack-internal|react-dom|chunk-[A-Z0-9]{6,}/

function parseFrames(text: string): StackFrame[] {
  const frames: StackFrame[] = []
  const lines = text.split(/\r?\n/)
  const push = (fn: string, file: string, line: number) => {
    const cleanFn = fn.replace(/^new\s+/, '').trim()
    frames.push({ fn: cleanFn, file: file.trim(), line, own: !NOT_OWN_RE.test(file) && !NOT_OWN_RE.test(cleanFn) })
  }
  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim()
    let m: RegExpMatchArray | null
    // JavaScript, Java, C#: "at fn (file:line:col)" and "at file:line:col"
    if ((m = line.match(/^at\s+(?:async\s+)?(.+?)\s*\((.+?):(\d+)(?::\d+)?\)$/))) push(m[1], m[2], Number(m[3]))
    else if ((m = line.match(/^at\s+(?:async\s+)?(\S+?):(\d+)(?::\d+)?$/))) push('', m[1], Number(m[2]))
    // Python: File "x.py", line 12, in fn
    else if ((m = line.match(/^File "(.+?)", line (\d+)(?:, in (.+))?$/))) push(m[3] ?? '', m[1], Number(m[2]))
    // Go: the function is on the line above the file
    else if ((m = line.match(/^((?:\/|[A-Za-z]:\\)\S+\.go):(\d+)(?:\s+\+0x[0-9a-f]+)?$/))) {
      push((lines[idx - 1] ?? '').trim().replace(/\(.*\)$/, ''), m[1], Number(m[2]))
    }
    // Ruby: "from file.rb:12:in `fn'"
    else if ((m = line.match(/^(?:from\s+)?(\S+\.rb):(\d+):in [`'](.+?)'/))) push(m[3], m[1], Number(m[2]))
    // Firefox and Safari: "fn@http://host/file.js:12:3"
    else if ((m = line.match(/^([\w$.<>/ ]*)@(\S+?):(\d+)(?::\d+)?$/))) push(m[1], m[2], Number(m[3]))
  })
  // Python lists the most recent call last; everything else lists it first.
  if (/^Traceback \(most recent call last\)/m.test(text)) frames.reverse()
  return frames
}

function parseError(text: string): { type: string; message: string } | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const shortType = (t: string) => t.split('.').pop() ?? t
  const named = /^(?:Uncaught\s+|Unhandled\s+\w+\s+|Exception in thread "[^"]*"\s+|Caused by:\s+)?\(?((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?:Error|Exception|Fault))\)?(?::\s*(.*))?$/

  // Python prints the error after the frames.
  if (/^Traceback \(most recent call last\)/m.test(text)) {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const m = lines[i].match(/^((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*(?:Error|Exception|Warning|Exit|Interrupt))(?::\s*(.*))?$/)
      if (m) return { type: shortType(m[1]), message: m[2] ?? '' }
    }
    // A library's own error class need not end in "Error": "psycopg2.errors.UndefinedColumn: column … does not exist".
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const m = lines[i].match(/^((?:[a-z_]\w*\.)+[A-Z]\w+):\s+(.+)$/)
      if (m) return { type: shortType(m[1]), message: m[2] }
    }
  }
  for (const line of lines) {
    const go = line.match(/^panic:\s*(.+)$/)
    if (go) return { type: 'panic', message: go[1] }
    const m = line.match(named)
    if (m) return { type: shortType(m[1]), message: m[2] ?? '' }
    // Ruby: "file.rb:12:in `x': message (NoMethodError)"
    const ruby = line.match(/:in [`'].+?':\s*(.+?)\s*\(([A-Z]\w*(?:Error|Exception))\)$/)
    if (ruby) return { type: ruby[2], message: ruby[1] }
  }
  return null
}

// ---- notes and email ----------------------------------------------------------------------------
const BULLET_RE = /^(?:[-*•–]|\d+[.)]|\[[ xX]?\])\s+(.+)$/
const ACTION_HEADER_RE = /^(?:#+\s*)?(?:action items?|actions|next steps?|to-?dos?|follow[- ]?ups?|tasks?)\s*:?\s*$/i
const ANY_HEADER_RE = /^(?:#+\s*)?[A-Z][A-Za-z ]{2,28}:\s*$/
const ACTION_CUE_RE =
  /\b(?:will|to|needs?|should|must|please|pls|send|review|fix|schedule|prepare|share|update|draft|book|call|email|check|confirm|ship|write|finish|create|set up|follow up|decide|ask)\b/i
const ASK_CUE_RE = /\b(?:can you|could you|would you|please|pls|needs? to|let'?s|make sure|don'?t forget|remember to|(?:we|i) (?:also |still |just )?need)\b/i
const NOT_A_NAME = new Set(
  [
    'Note Notes Agenda Action Actions Todo Subject Re Fwd Date Deadline Budget Summary Decision Decisions Next Update Updates',
    'From To Cc Ps Fyi Topic Time Location Link Links Hi Hey Hello Dear Thanks Thank Best Regards Cheers Attendees Participants',
    'Present People Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August',
    'September October November December Meeting Sync Standup Call Recap Minutes Team All Everyone Someone Question Questions',
    'Open Done Blocked Blocker Blockers Status Goal Goals Risks Risk Context Background Outcome Outcomes Item Items Step Steps',
    'We It This That They You He She There Need Needs Want Have Going Plan Plans Try Remember Make Please Also Then And But If So',
    'The Our My Your Who What When Where Why How Issue Issues Problem Problems Resources Owner Owners Due Priority Scope Timeline',
    'Result Results Idea Ideas Bug Bugs Fix Fixes Feature Features Release Version Reminder Warning Error Info Tip Example Title',
    'Name Type Size Color Colour Price Cost Total Amount Today Tomorrow Yesterday Now Later Soon Not No Yes Ok Okay Sure Just',
    'Decided Decision Decisions Agreed Agenda Action Actions Todo Update Updates Note Notes Next Fyi Re Topic Topics Followup Ask Asks Answer Discussed Parked Later Waiting Pending Shipped Launched',
  ]
    .join(' ')
    .split(' '),
)
const NAME = String.raw`[A-Z][a-z]{1,14}(?: [A-Z][a-z]{1,14})?`

interface NotesRead {
  people: string[]
  actions: string[]
  sender: string
  /** Where the first named person, or the list of attendees, sits in the text. */
  peopleSpan: { start: number; end: number } | null
  looksLikeNotes: boolean
}

function readNotes(text: string): NotesRead {
  const lines = text.split(/\r?\n/)
  const trimmed = lines.map((l) => l.trim())
  const people: string[] = []
  let peopleSpan: NotesRead['peopleSpan'] = null
  const addPerson = (raw: string, at?: number) => {
    const name = raw.trim().replace(/^@/, '').replace(/[.,;:]+$/, '')
    if (!name || name.length > 30 || NOT_A_NAME.has(name.split(' ')[0])) return
    if (!people.some((p) => p.toLowerCase() === name.toLowerCase())) people.push(name)
    if (!peopleSpan && at !== undefined && at >= 0) peopleSpan = { start: at, end: at + raw.trim().length }
  }

  // "Attendees: Maya, Tom, Priya"
  const list = text.match(/^[ \t]*(?:attendees|participants|present|people|with|cc)\s*:[ \t]*(.+)$/im)
  if (list?.[1] && list.index !== undefined) {
    const start = list.index + list[0].indexOf(list[1])
    const names = list[1].split(/\s*(?:,|;|&|\band\b)\s*/).filter(Boolean)
    if (names.length >= 1 && names.every((n) => n.length <= 30)) {
      peopleSpan = { start, end: start + Math.min(list[1].trimEnd().length, 44) }
      names.forEach((n) => addPerson(n))
    }
  }

  // "From: Maya Chen <maya@…>"
  const from = text.match(/^[ \t]*from:[ \t]*([^<\n]+?)(?:\s*<[^>]*>)?[ \t]*$/im)
  let sender = ''
  if (from?.[1] && /^[A-Z]/.test(from[1])) {
    sender = from[1].trim()
    addPerson(sender, text.indexOf(sender))
  }

  // A name that opens a line and owns what follows: "Maya: …", "Tom to send …", "Priya will …".
  // One such line could be any capitalised word; two different ones are people.
  const ownerRe = new RegExp(String.raw`^[ \t]*(?:[-*•–]|\d+[.)])?[ \t]*(${NAME})(?::[ \t]*\S|\s+[-–—]\s|\s+(?:to|will|is going to|should|needs to)\b)`, 'gm')
  const owners: Array<{ name: string; at: number }> = []
  let om: RegExpExecArray | null
  while ((om = ownerRe.exec(text)) !== null) {
    if (!NOT_A_NAME.has(om[1].split(' ')[0])) owners.push({ name: om[1], at: om.index + om[0].indexOf(om[1]) })
  }
  const known = new Set(people.map((p) => p.toLowerCase()))
  const distinctOwners = new Set(owners.map((o) => o.name.toLowerCase()))
  for (const o of owners) {
    if (distinctOwners.size >= 2 || known.has(o.name.toLowerCase())) addPerson(o.name, o.at)
  }

  // @handles
  const handleRe = /(?:^|[\s(])(@[A-Za-z][\w.-]{1,30})/g
  let hm: RegExpExecArray | null
  while ((hm = handleRe.exec(text)) !== null) addPerson(hm[1], hm.index + hm[0].indexOf(hm[1]))

  // A sign-off: "Thanks,\nMaya"
  const signIdx = trimmed.findIndex((l) => /^(?:thanks|thank you|many thanks|best|best regards|kind regards|regards|cheers|br|sincerely)[,!.]?$/i.test(l))
  if (signIdx >= 0) {
    const next = trimmed.slice(signIdx + 1).find(Boolean) ?? ''
    if (new RegExp(`^${NAME}$`).test(next) && !NOT_A_NAME.has(next.split(' ')[0])) {
      sender = sender || next
      addPerson(next, text.lastIndexOf(next))
    }
  }
  const greeting = /^(?:hi|hey|hello|dear)\b/i.test(trimmed.find(Boolean) ?? '')

  // What is asked for: the list under "Action items", else bullets that ask, else sentences that ask.
  const clean = (raw: string) => {
    let t = raw.replace(BULLET_RE, '$1').replace(/\s+/g, ' ').trim().replace(/[.;,]+$/, '')
    // "Could you send the contract?" is a thing to do: "Send the contract".
    const asked = t.replace(/^(?:(?:and|also|so|then)\s+)?(?:(?:can|could|would|will) you\s+)?(?:(?:please|pls|kindly)\s+)?/i, '')
    if (asked.length < t.length && asked.length >= 4) t = (asked.charAt(0).toUpperCase() + asked.slice(1)).replace(/\?+$/, '')
    return t.length <= 84 ? t : `${t.slice(0, 81).trimEnd()}…`
  }
  let actions: string[] = []
  const headerIdx = trimmed.findIndex((l) => ACTION_HEADER_RE.test(l))
  if (headerIdx >= 0) {
    for (const l of trimmed.slice(headerIdx + 1)) {
      if (!l) {
        if (actions.length > 0) break
        continue
      }
      if (ANY_HEADER_RE.test(l)) break
      actions.push(clean(l))
    }
  }
  const bullets = trimmed.filter((l) => BULLET_RE.test(l))
  if (actions.length === 0) actions = bullets.filter((l) => ACTION_CUE_RE.test(l)).map(clean)
  if (actions.length === 0) {
    actions = text
      .replace(/\s+/g, ' ')
      .split(/(?<=[.!?])\s+/)
      .filter((s) => ASK_CUE_RE.test(s) && s.length >= 12)
      .map(clean)
  }
  actions = Array.from(new Set(actions.filter((a) => a.length >= 4))).slice(0, 6)

  const filled = trimmed.filter(Boolean)
  const titled = /^(?:#+\s*)?(?:meeting|sync|stand-?up|call|1:1|retro|notes|minutes|agenda|recap|summary|kick-?off|weekly|daily)\b/i.test(filled[0] ?? '')
  const looksLikeNotes =
    filled.length >= 2 &&
    ((actions.length >= 1 && (people.length >= 1 || filled.length >= 4 || bullets.length >= 2)) ||
      titled ||
      (greeting && signIdx >= 0 && text.length >= 120))

  return { people: people.slice(0, 6), actions, sender, peopleSpan, looksLikeNotes }
}

// ---- the clip -----------------------------------------------------------------------------------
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

  // 1. Colours come first: "#1E2A3B" must not be read as issue number 1.
  const palette: ParsedClip['palette'] = []
  const colorAt = new Set<number>()
  const colorHits: Array<{ index: number; raw: string; hex: string }> = []
  HEX_RE.lastIndex = 0
  let cm: RegExpExecArray | null
  while ((cm = HEX_RE.exec(redactedText)) !== null) {
    const digits = cm[0].length - 1
    const before = redactedText.slice(Math.max(0, cm.index - 3), cm.index)
    // "#180" is an issue and "#fff" is a colour: a short code counts when it has a letter or sits in a declaration.
    if (digits <= 4 && !/[a-f]/i.test(cm[0]) && !/[:=]\s*['"]?$/.test(before)) continue
    if (/[\w/]$/.test(before)) continue
    const hex = normalizeHex(cm[0])
    if (hex) colorHits.push({ index: cm.index, raw: cm[0], hex })
  }
  RGB_RE.lastIndex = 0
  while ((cm = RGB_RE.exec(redactedText)) !== null) {
    const [r, g, b] = [Number(cm[1]), Number(cm[2]), Number(cm[3])]
    if (r <= 255 && g <= 255 && b <= 255) colorHits.push({ index: cm.index, raw: cm[0], hex: rgbToHex(r, g, b) })
  }
  colorHits.sort((a, b) => a.index - b.index)
  for (const hit of colorHits) {
    colorAt.add(hit.index)
    if (palette.some((c) => c.hex === hit.hex)) continue
    const lineStart = redactedText.lastIndexOf('\n', hit.index - 1) + 1
    const lead = redactedText.slice(lineStart, hit.index)
    const declared = lead.match(/([$@\w][\w.-]*)['"]?\s*[:=]\s*['"]?$/)?.[1]
    const worded = lead.match(/([A-Za-z][\w-]*)\s*[-–:]?\s*$/)?.[1]
    const name = declared ?? (worded && !COLOR_FILLER.has(worded.toLowerCase()) ? worded : '')
    palette.push({ hex: hit.hex, name: name.trim().replace(/^-+/, '') })
  }
  const colors = palette.map((c) => c.hex)
  if (colors.length >= 2) {
    for (const hit of colorHits.slice(0, 8)) addSpan('color', hit.hex, hit.index, hit.index + hit.raw.length, hit.raw, 'palette')
    facts.push({ k: 'colors', v: colors.slice(0, 8), ref: 'palette' })
  }

  // 2. GitHub issues (from both text and HTML hrefs)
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
  GH_BARE_ISSUE_RE.lastIndex = 0
  while ((gm = GH_BARE_ISSUE_RE.exec(redactedText)) !== null) {
    const start = gm.index + (gm[0].length - gm[1].length - 1)
    if (colorAt.has(start)) continue
    if (issues.length > 0) {
      // A bare #184 belongs to the repo already named in the text.
      pushIssue(issues[0].owner, issues[0].repo, gm[1], start, start + gm[1].length + 1, `#${gm[1]}`)
    } else {
      // Kept without a repo, so a follow-up such as "also needs #184" still carries the number.
      const num = Number(gm[1])
      keys.add(`issue:${num}`)
      addSpan('github_issue', `#${num}`, start, start + gm[1].length + 1, `#${gm[1]}`, 'head')
      facts.push({ k: 'issue.ref', v: `#${num}`, ref: `issue_${num}` })
    }
  }

  // 3. Cron
  let cron: string | null = null
  let cronCommand = ''
  const cronHit = redactedText.match(CRON_RE) ?? redactedText.match(CRON_MACRO_RE)
  if (cronHit?.[1]) {
    const expr = cronHit[1].trim()
    const idx = redactedText.indexOf(expr, cronHit.index ?? 0)
    const lineStart = redactedText.lastIndexOf('\n', idx - 1) + 1
    const lineEnd = redactedText.indexOf('\n', idx)
    const lead = redactedText.slice(lineStart, idx).trim()
    const rest = redactedText.slice(idx + expr.length, lineEnd < 0 ? undefined : lineEnd).trim()
    // Five plain numbers in a row are not a schedule: it needs a star, a step, a range, a list or a name.
    const shaped = /[*/@,-]|[a-z]/i.test(expr)
    const lineCount = redactedText.trim().split(/\r?\n/).length
    if (shaped && parseCron(expr) && lineCount <= 6 && lead.length <= 24) {
      cron = expr
      cronCommand = rest.replace(/^["'`]+|["'`]+$/g, '').slice(0, 160)
      addSpan('cron', cron, idx, idx + expr.length, expr, 'next')
      facts.push({ k: 'cron.expr', v: cron, ref: 'next' })
    }
  }

  // 4. Table (TSV, CSV, Markdown, or columns lined up with spaces)
  const table = cron ? null : parseTable(redactedText)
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

  // 5. Curl / HTTP error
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

  // 6. Stack trace: the frames, which of them are the paster's own code, and the error they belong to
  const stackFrames = table ? [] : parseFrames(redactedText)
  const error = stackFrames.length > 0 ? parseError(redactedText) : null
  const isTrace = stackFrames.length >= 2 || (stackFrames.length === 1 && error !== null)
  if (isTrace) {
    const top = stackFrames.find((f) => f.own) ?? stackFrames[0]
    for (const f of stackFrames) {
      const fileSlug = f.file.split(/[\\/]/).pop()?.replace(/\.\w+$/, '').toLowerCase()
      if (f.own && fileSlug && fileSlug.length >= 4) keys.add(`proj:${fileSlug}`)
    }
    const where = `${top.file}:${top.line}`
    const at = redactedText.indexOf(where)
    if (at >= 0) addSpan('stacktrace', where, at, at + where.length, where, 'where')
    facts.push({ k: 'stack.top', v: `${top.fn || 'top frame'} (${where})`, ref: 'where' })
    if (error) facts.push({ k: 'stack.error', v: `${error.type}: ${error.message}`.slice(0, 160), ref: 'error' })
  }

  // 6b. Ticket keys ("JIRA-2291")
  const tickets: string[] = []
  if (!table && !curl && !cron && !isTrace) {
    TICKET_RE.lastIndex = 0
    let tm: RegExpExecArray | null
    while ((tm = TICKET_RE.exec(redactedText)) !== null) {
      const key = tm[1]
      if (NOT_A_TICKET_RE.test(key) || tickets.includes(key)) continue
      tickets.push(key)
      keys.add(`ticket:${key.toLowerCase()}`)
      facts.push({ k: 'ticket', v: key, ref: 'head' })
      // The first reference becomes the tile; a GitHub issue named in the same text comes first.
      if (tickets.length === 1 && issues.length === 0) addSpan('ticket', key, tm.index, tm.index + key.length, key, 'head')
    }
  }

  // 7. Deadlines (not in a table, a request, a schedule or a trace: their numbers are not dates).
  // Notes often open with the day they were taken: the deadline is the date someone is held to,
  // the one after "by" or "before", or the one that names an hour.
  const deadlines: ParsedDeadline[] = []
  const when = !table && !curl && !cron && !isTrace ? readMoments(redactedText, referenceDate) : { moments: [], taken: [] }
  for (const m of when.moments.slice(0, 2)) {
    deadlines.push({ iso: m.iso, label: m.text, raw: m.text, cued: m.cued })
    // Only the date that becomes the Deadline tile is marked.
    if (deadlines.length === 1) addSpan('deadline', m.text, m.start, m.end, m.text, 'due')
    facts.push({ k: 'deadline.iso', v: m.iso, ref: 'due' })
  }

  // 8. How long the work takes: a budget for the focus timer, or an estimate in days
  const budgets: ParsedBudget[] = []
  if (!table && !cron && !isTrace) {
    for (const e of readEfforts(redactedText, when.taken)) {
      const budget: ParsedBudget = { seconds: e.seconds, hours: Math.round((e.seconds / 3600) * 100) / 100, label: e.label, unit: e.unit, amount: e.amount, cued: e.cued }
      budgets.push(budget)
      if (budgets.length === 1) addSpan('budget', e.label, e.start, e.end, e.text, fitsTimer(budget) ? 'work' : 'est')
      facts.push({ k: 'budget.hours', v: budget.hours, ref: 'work' })
    }
  }

  // 9. Money. The amount that matters comes first: the one on a "Total" line, or on a bill the largest one.
  // A rate ("12h x €95") or one line of a bill is not what is owed.
  const found: Array<{ amount: number; currency: string; raw: string; at: number; total: boolean }> = []
  MONEY_RE.lastIndex = 0
  let mm: RegExpExecArray | null
  while (!table && (mm = MONEY_RE.exec(redactedText)) !== null) {
    const sym = (mm[1] ?? mm[4] ?? '$').toUpperCase()
    const currency = sym === '€' || sym === 'EUR' ? 'EUR' : sym === '£' || sym === 'GBP' ? 'GBP' : 'USD'
    const amount = readNumberCell((mm[2] ?? mm[3] ?? '').replace(/[\u00a0\u202f]/g, ' '))?.n ?? Number.NaN
    if (Number.isFinite(amount) && amount > 0) {
      const lineStart = redactedText.lastIndexOf('\n', mm.index - 1) + 1
      const lineEnd = redactedText.indexOf('\n', mm.index)
      const line = redactedText.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
      found.push({ amount, currency, raw: mm[0], at: mm.index, total: TOTAL_LINE_RE.test(line) && !/\b(?:sub-?total|zwischensumme)\b/i.test(line) })
    }
  }
  const totals = found.filter((f) => f.total)
  const main =
    totals[totals.length - 1] ??
    (found.length >= 3 ? found.reduce((a, b) => (b.amount > a.amount ? b : a)) : found[0])
  const money: Array<{ amount: number; currency: string; raw: string }> = []
  for (const f of main ? [main, ...found.filter((x) => x !== main)] : found) {
    money.push({ amount: f.amount, currency: f.currency, raw: f.raw })
    facts.push({ k: 'money', v: `${f.amount} ${f.currency}`, ref: 'total' })
  }
  if (main) addSpan('money', main.raw, main.at, main.at + main.raw.length, main.raw, 'money')

  // 10. Notes and email: who is in them and what they ask for
  const structured = Boolean(table || curl || cron || isTrace || secrets.length > 0)
  const notes = structured ? null : readNotes(redactedText)
  if (notes?.peopleSpan && notes.people.length > 0) {
    const { start, end } = notes.peopleSpan
    addSpan('person', notes.people[0], start, end, redactedText.slice(start, end), 'people')
  }

  // 11. URLs
  const urls = Array.from(new Set([...(redactedText.match(URL_RE) ?? []), ...htmlUrls]))

  // Detect project keyword hints in plain text (e.g., "checkout", "invoice", "retainer")
  const domainTokens = redactedText.toLowerCase().match(/\b(?:checkout|billing|invoices?|auth|oauth|streaming|retainer|onboarding)\b/g)
  if (domainTokens) {
    for (const tok of domainTokens) keys.add(`proj:${tok.replace(/s$/, '')}`)
  }

  // What the paste mainly is
  const isPalette = colors.length >= 3 || (colors.length === 2 && (redactedText.length < 200 || !notes?.looksLikeNotes))
  let kind: EntityDigest['kind'] = 'text'
  if (secrets.length > 0) kind = 'airlock'
  else if (cron) kind = 'cron'
  else if (curl) kind = 'airlock'
  else if (table) kind = table.kind === 'hours' ? 'timesheet' : table.kind === 'money' ? 'costs' : 'table'
  else if (isTrace) kind = 'log'
  // Notes that name an issue in passing are still notes; one line with an issue and a deadline is a task.
  else if (notes?.looksLikeNotes && !isPalette && ((issues.length === 0 && tickets.length === 0) || notes.actions.length >= 2)) kind = 'notes'
  else if (issues.length > 0 || tickets.length > 0 || (deadlines.length > 0 && budgets.length > 0)) kind = 'issue'
  else if (isPalette) kind = 'palette'
  else if (notes?.looksLikeNotes) kind = 'notes'
  // A JSON record that names an invoice is still data, not a letter about one.
  else if (!/^\s*[{[]/.test(redactedText) && /\b(?:client|retainer|usd|eur|discount|invoice|deadline|update)\b/i.test(redactedText)) kind = 'email'

  spans.sort((a, b) => a.start - b.start)

  const parsed: ParsedClip = {
    redactedText,
    kind,
    spans,
    issues,
    tickets,
    deadlines,
    budgets,
    table,
    curl,
    secrets,
    cron,
    cronCommand,
    colors,
    palette,
    money,
    stackFrames: isTrace ? stackFrames : [],
    error: isTrace ? error : null,
    people: notes?.people ?? [],
    actions: notes?.actions ?? [],
    sender: notes?.sender ?? '',
    urls,
    keys: Array.from(keys),
    facts: facts.slice(0, 12),
  }

  const record: ClipRecord = {
    id: clipId,
    at: referenceDate.getTime(),
    raw,
    html,
    redactedText,
    parsed,
    secrets: vaultMap,
  }
  return record
}
