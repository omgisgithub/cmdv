import { existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { cors } from 'hono/cors'
import { streamSSE } from 'hono/streaming'
import { checkProxyGuards, getSpendSnapshot } from './guard'
import {
  getProviderCapabilities,
  runConsolidatorBrain,
  runReflexBrain,
  runVisionBrain,
  type ConsolidateRequestPayload,
  type ReflexRequestPayload,
  type VisionRequestPayload,
} from './providers'
import { fetchFxRate, fetchGitHubIssue } from './tools'

// Load root .env if present (Node 24 native)
const rootEnv = resolve(import.meta.dirname, '../../../.env')
if (existsSync(rootEnv) && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(rootEnv)
  } catch {
    // ignore
  }
}

const app = new Hono()

const ALLOWED_ORIGINS = new Set([
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:8792',
  'http://127.0.0.1:8792',
  'tauri://localhost',
  'http://tauri.localhost',
  ...(process.env.PUBLIC_ORIGIN ? [process.env.PUBLIC_ORIGIN.trim()] : []),
])

app.use(
  '/api/*',
  cors({
    origin: (origin) => (!origin || ALLOWED_ORIGINS.has(origin) ? origin || '*' : null),
    allowHeaders: ['Content-Type', 'X-Device-Id'],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
  }),
)

function clientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  const fwd = c.req.header('x-forwarded-for')
  if (fwd) return fwd.split(',')[0].trim()
  return c.req.header('x-real-ip') || '127.0.0.1'
}

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    providers: getProviderCapabilities(),
    spend: getSpendSnapshot(),
  })
})

app.post('/api/reflex', async (c) => {
  const rawBody = await c.req.text()
  const deviceId = c.req.header('x-device-id') || 'anon'
  const guard = checkProxyGuards({ route: 'reflex', ip: clientIp(c), deviceId, rawBody })
  if (!guard.ok) return c.json({ error: guard.error }, guard.status)

  let payload: ReflexRequestPayload
  try {
    payload = JSON.parse(rawBody) as ReflexRequestPayload
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }

  return streamSSE(c, async (stream) => {
    const result = await runReflexBrain(payload, (delta, brain) => {
      void stream.writeSSE({
        event: 'delta',
        data: JSON.stringify({ delta, brain }),
      })
    })
    await stream.writeSSE({
      event: 'done',
      data: JSON.stringify(result),
    })
  })
})

app.post('/api/vision', async (c) => {
  const rawBody = await c.req.text()
  const deviceId = c.req.header('x-device-id') || 'anon'
  const guard = checkProxyGuards({ route: 'vision', ip: clientIp(c), deviceId, rawBody })
  if (!guard.ok) return c.json({ error: guard.error }, guard.status)

  let payload: VisionRequestPayload
  try {
    payload = JSON.parse(rawBody) as VisionRequestPayload
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }
  if (!payload.base64 || !payload.benchId || !payload.clipId) {
    return c.json({ error: 'Missing image payload' }, 400)
  }
  const out = await runVisionBrain(payload)
  return c.json(out)
})

app.post('/api/consolidate', async (c) => {
  const rawBody = await c.req.text()
  const deviceId = c.req.header('x-device-id') || 'anon'
  const guard = checkProxyGuards({ route: 'consolidate', ip: clientIp(c), deviceId, rawBody })
  if (!guard.ok) return c.json({ error: guard.error }, guard.status)

  let payload: ConsolidateRequestPayload
  try {
    payload = JSON.parse(rawBody) as ConsolidateRequestPayload
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400)
  }

  if (!Array.isArray(payload.benches) || payload.benches.length === 0 || payload.benches.length > 5) {
    return c.json({ error: 'benches must have 1 to 5 items' }, 400)
  }

  const out = await runConsolidatorBrain(payload)
  return c.json(out)
})

app.get('/api/tools/github-issue', async (c) => {
  const repo = c.req.query('repo') || ''
  const num = Number(c.req.query('number') || '0')
  if (!repo || !Number.isFinite(num) || num <= 0) {
    return c.json({ error: 'Missing repo or number' }, 400)
  }
  // The description stays on the server: the browser shows the title, the labels and the link.
  const { body: _body, ...data } = await fetchGitHubIssue(repo, num)
  return c.json(data)
})

app.get('/api/tools/fx', async (c) => {
  const from = c.req.query('from') || 'EUR'
  const to = c.req.query('to') || 'USD'
  const data = await fetchFxRate(from, to)
  return c.json(data)
})

// Serve production Vite build when `dist/` exists
const distDir = resolve(import.meta.dirname, '../dist')
if (existsSync(distDir)) {
  const staticRoot = relative(process.cwd(), distDir) || '.'
  // The page, its script and its fonts are gzipped: on a 10 Mbit line the first load went from 0.85 s to 0.36 s.
  // The API stays as it is: its answer is a stream, and a compressor would hold it back until it has a block.
  const gzip = compress()
  app.use('/*', (c, next) => (c.req.path.startsWith('/api/') ? next() : gzip(c, next)))
  // File names under /assets carry a hash of their content: a browser may keep them for good.
  app.use('/assets/*', async (c, next) => {
    await next()
    if (c.res.status === 200) c.header('Cache-Control', 'public, max-age=31536000, immutable')
  })
  app.use('/*', serveStatic({ root: staticRoot }))
  app.get('*', serveStatic({ path: `${staticRoot}/index.html` }))
}

const port = Number(process.env.PORT || 8792)
if (process.env.NODE_ENV !== 'test') {
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`[cmdv] api listening on http://127.0.0.1:${info.port}`)
  })
}

export { app }
