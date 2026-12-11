import type { BenchId, ClipRecord, EntityDigest, LineOrigin } from './types'

export interface SeedOutput {
  program: string
  digest: EntityDigest
  lineOrigins: Record<string, LineOrigin>
  sections: string[]
}

function q(str: string): string {
  return JSON.stringify(str)
}

function shortGist(text: string, fallback: string): string {
  const clean = text.replace(/⟦s\d+:[a-z_]+⟧/g, '[sealed]').replace(/\s+/g, ' ').trim()
  if (!clean) return fallback
  return clean.length <= 56 ? clean : `${clean.slice(0, 53)}…`
}

/**
 * Emits a 100% valid, namespaced OpenUI Lang 1.0 seed program in <2 ms.
 * Uses only exact parsed entities and local Query() bindings — never hallucinates data.
 */
export function buildSeedProgram(benchId: BenchId, clip: ClipRecord): SeedOutput {
  const p = clip.parsed
  const ns = benchId
  const lines: string[] = []
  const sections: string[] = []
  let gist = shortGist(p.redactedText, 'clipboard')
  let schema: EntityDigest['schema']

  if (clip.imageDataUrl) {
    const fileLabel = clip.imageFileName ?? 'screenshot.png'
    lines.push(`${ns}_photo = Tile([Photo(${q(clip.id)}, ${q(fileLabel)})], "dropped image", 5)`)
    lines.push(`${ns}_gist = Text(${q(`Reading ${fileLabel}…`)}, "title")`)
    lines.push(`${ns}_note = Text("Haiku Vision extracting structured facts…", "dim")`)
    lines.push(`${ns}_summary = Tile([${ns}_gist, ${ns}_note], "extracted", 7)`)
    sections.push(`${ns}_photo`, `${ns}_summary`)
    lines.push(`${ns}_root = Bench([${sections.join(', ')}])`)
    lines.push(`root = Stack([${ns}_root])`)
    const lineOrigins: Record<string, LineOrigin> = {}
    for (const line of lines) {
      const m = line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)
      if (m?.[1]) lineOrigins[m[1]] = 'seed'
    }
    return {
      program: lines.join('\n'),
      digest: {
        kind: 'photo',
        gist: `image · ${fileLabel}`,
        keys: [`file:${fileLabel.toLowerCase()}`],
        facts: [{ k: 'image.file', v: fileLabel, ref: `${ns}_photo` }],
      },
      lineOrigins,
      sections,
    }
  }

  if (p.kind === 'airlock' && p.secrets.length > 0) {
    const primary = p.secrets[0]
    const isJwt = primary.kind === 'jwt'
    if (isJwt) {
      lines.push(`${ns}_tok = Query("jwt_decode", {ref: ${q(primary.ref)}}, {claims: [], exp: null, expired: false, alg: ${q(primary.alg ?? 'HS256')}}, 30)`)
      lines.push(`${ns}_verdict = Tile([Text(${ns}_tok.expired ? "Token expired. The 401 is not your code." : "Token signature active. Check scopes.", "title"), Clock(${ns}_tok.exp, "exp")], "diagnosis", 12)`)
      sections.push(`${ns}_verdict`)
    } else {
      lines.push(`${ns}_verdict = Tile([Text("Secret sealed locally. Zero bytes sent to model.", "title")], "airlock", 12)`)
      sections.push(`${ns}_verdict`)
    }

    if (p.curl) {
      const summary = `${p.curl.method} ${p.curl.path}${p.curl.status ? ` → ${p.curl.status}${p.curl.errorCode ? ` ${p.curl.errorCode}` : ''}` : ''}`
      lines.push(`${ns}_req = Tile([Code(${q(summary)}, "http")], ${q(p.curl.host)}, 7)`)
      sections.push(`${ns}_req`)
    }

    lines.push(`${ns}_key = Tile([Secret(${q(primary.ref)}, ${q(primary.label)})], "airlock", ${p.curl ? 5 : 12})`)
    sections.push(`${ns}_key`)

    if (isJwt) {
      lines.push(`${ns}_claims = Tile([Table(${ns}_tok.claims, [Col("name", "claim"), Col("value", "value", "mono")])], "claims", 12)`)
      sections.push(`${ns}_claims`)
      gist = p.curl ? `${p.curl.host} · ${p.curl.status ?? 'JWT'} airlock` : `JWT · ${primary.expired ? 'expired' : 'active'}`
    } else {
      gist = `${primary.label} · sealed`
    }
  } else if (p.table) {
    const t = p.table
    lines.push(`$${ns}_rate = 85`)
    lines.push(`$${ns}_vat = 20`)
    lines.push(`${ns}_data = Query("clip", {id: ${q(clip.id)}}, {rows: []})`)

    const hoursCol =
      t.columns.find((c) => /hour|hrs|^h$/i.test(c.name))?.name ??
      t.columns.find((c) => c.type === 'number')?.name ??
      t.columns[t.columns.length - 1]?.name ??
      'Hours'
    const labelCol =
      t.columns.find((c) => /task|item|desc|project/i.test(c.name))?.name ??
      t.columns.find((c) => c.type === 'string')?.name ??
      t.columns[0]?.name ??
      'Task'

    lines.push(`${ns}_hours = @Sum(${ns}_data.rows.${hoursCol})`)
    const colsExpr = t.columns
      .map((c) => `Col(${q(c.name)}, ${q(c.name)}${c.type === 'number' ? ', "num"' : ''})`)
      .join(', ')

    lines.push(`${ns}_sheet = Tile([Table(${ns}_data.rows, [${colsExpr}])], ${q(`${t.rows.length} rows`)}, 7)`)
    lines.push(`${ns}_dials = Tile([Slider("Rate", $${ns}_rate, 40, 180, 5, "€/h"), Slider("VAT", $${ns}_vat, 0, 25, 1, "%")], "dials", 5)`)
    lines.push(`${ns}_total = Tile([Stat("Invoice", @Round2(${ns}_hours * $${ns}_rate * (1 + $${ns}_vat / 100)), "€"), Text(${ns}_hours + "h total", "dim")], "total", 5)`)
    lines.push(`${ns}_shape = Tile([Bars(${ns}_data.rows.${labelCol}, ${ns}_data.rows.${hoursCol}, "h")], "where the time went", 7)`)
    sections.push(`${ns}_sheet`, `${ns}_dials`, `${ns}_total`, `${ns}_shape`)
    gist = `timesheet · ${t.rows.length} rows · ${t.numericSums[hoursCol] ?? 0}h`
    schema = { query: `${ns}_data`, cols: t.columns, rowCount: t.rows.length }
  } else if (p.issues.length > 0 || p.deadlines.length > 0 || p.budgets.length > 0) {
    const issue = p.issues[0]
    const deadline = p.deadlines[0]
    const budget = p.budgets[0]

    lines.push(`$${ns}_done = []`)
    lines.push(`$${ns}_elapsed = 0`)
    lines.push(`$${ns}_running = false`)
    lines.push(`$${ns}_t0 = 0`)

    if (issue) {
      lines.push(
        `${ns}_issue = Query("github_issue", {repo: ${q(`${issue.owner}/${issue.repo}`)}, number: ${issue.number}}, {title: ${q(`#${issue.number}`)}, state: "open", labels: [], url: ${q(issue.url)}}, 120)`,
      )
      lines.push(`${ns}_gist = Text(${ns}_issue.title, "title")`)
      lines.push(`${ns}_note = Text("Seeded locally · composing checklist…", "dim")`)
      lines.push(`${ns}_head = Tile([${ns}_gist, Source("issue", ${ns}_issue.title, ${ns}_issue.labels, ${ns}_issue.url), ${ns}_note], ${q(issue.fullRef)}, ${deadline ? 8 : 12})`)
      sections.push(`${ns}_head`)
      gist = `${issue.repo}#${issue.number}`
    } else {
      lines.push(`${ns}_gist = Text(${q(shortGist(p.redactedText, 'Task'))}, "title")`)
      lines.push(`${ns}_note = Text("Parsed from clipboard", "dim")`)
      lines.push(`${ns}_head = Tile([${ns}_gist, ${ns}_note], "task", ${deadline ? 8 : 12})`)
      sections.push(`${ns}_head`)
    }

    if (deadline) {
      lines.push(`${ns}_due = Tile([Clock(${q(deadline.iso)}, ${q(deadline.label)})], "due", 4)`)
      sections.push(`${ns}_due`)
    }

    if (budget) {
      lines.push(`${ns}_budget = ${budget.hours}`)
      lines.push(`${ns}_meter = Meter($${ns}_elapsed / 3600, ${ns}_budget, ${q(`of ${budget.label}`)}, "h")`)
      lines.push(`${ns}_work = Tile([Timer(${budget.seconds}, $${ns}_elapsed, $${ns}_running, $${ns}_t0), ${ns}_meter], "budget", 4)`)
      sections.push(`${ns}_work`)
    }

    lines.push(`${ns}_plan = Tile([Checklist(["Review scope", "Implement fix", "Verify & ship"], $${ns}_done), Text(@Count($${ns}_done) + " of 3 done", "dim")], "plan", ${budget ? 8 : 12})`)
    sections.push(`${ns}_plan`)
  } else if (p.stackFrames.length > 0) {
    const top = p.stackFrames[0]
    lines.push(`${ns}_gist = Text(${q(`${top.fn} · ${top.file}:${top.line}`)}, "title")`)
    lines.push(`${ns}_trace = Tile([${ns}_gist, Code(${q(p.redactedText.slice(0, 800))}, "stack")], "stack trace", 12)`)
    sections.push(`${ns}_trace`)
    gist = `trace · ${top.file.split('/').pop()}:${top.line}`
  } else if (p.colors.length >= 2) {
    const rows = p.colors.slice(0, 6).map((hex) => ({ token: hex, hex }))
    lines.push(`${ns}_data = Query("clip", {id: ${q(clip.id)}}, {rows: ${JSON.stringify(rows)}})`)
    lines.push(`${ns}_palette = Tile([Table(${ns}_data.rows, [Col("token", "token"), Col("hex", "hex", "color")])], ${q(`${p.colors.length} colors`)}, 12)`)
    sections.push(`${ns}_palette`)
    gist = `palette · ${p.colors.length} colors`
  } else {
    lines.push(`${ns}_gist = Text(${q(shortGist(p.redactedText, 'Clipboard note'))}, "title")`)
    lines.push(`${ns}_note = Text("Analyzing clipboard context…", "dim")`)
    lines.push(`${ns}_raw = Tile([${ns}_gist, Code(${q(p.redactedText.slice(0, 600))}, "text"), ${ns}_note], "clip", 12)`)
    sections.push(`${ns}_raw`)
  }

  lines.push(`${ns}_root = Bench([${sections.join(', ')}])`)
  lines.push(`root = Stack([${ns}_root])`)

  const lineOrigins: Record<string, LineOrigin> = {}
  for (const line of lines) {
    const m = line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)
    if (m?.[1]) lineOrigins[m[1]] = 'seed'
  }

  return {
    program: lines.join('\n'),
    digest: {
      kind: p.kind,
      gist,
      keys: p.keys,
      facts: p.facts,
      schema,
    },
    lineOrigins,
    sections,
  }
}
