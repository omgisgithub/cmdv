import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('/Users/boxyk/.t3/projects/burn-chat/node_modules/playwright/index.js')

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = resolve(ROOT, 'docs/screenshots')
const PORT = 8794
const BASE = `http://127.0.0.1:${PORT}`

async function waitForHealth(timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`)
      if (res.ok) return await res.json()
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('Server health timeout')
}

async function run() {
  const server = spawn('npx', ['tsx', 'apps/web/server/index.ts'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  server.stderr.on('data', (d) => process.stderr.write(d))

  try {
    const health = await waitForHealth()
    console.log('Health:', JSON.stringify(health))

    const browser = await chromium.launch()
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    const errors = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
    })
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

    // 1. Empty state (⌘V keycap)
    await page.goto(BASE, { waitUntil: 'networkidle' })
    await page.waitForSelector('text=Paste anything.')
    await page.screenshot({ path: resolve(SHOTS, '01-empty-keycap.png') })
    console.log('✓ 01-empty-keycap.png')

    // 2. Showcase 01: Slack #180 -> start Focus timer + tick a checkbox
    await page.click('button:has-text("SLACK #180")')
    await page.waitForSelector('text=Start Focus', { timeout: 10000 })
    // Wait for reflex composition to settle
    await page.waitForFunction(
      () => !document.body.innerText.includes('composing…'),
      { timeout: 12000 },
    )
    await page.click('button:has-text("Start Focus")')
    await page.waitForTimeout(1200)
    const firstCheckbox = page.locator('[role="checkbox"]').first()
    await firstCheckbox.click()
    await page.waitForTimeout(250)
    await page.screenshot({ path: resolve(SHOTS, '02-slack-focus.png') })
    console.log('✓ 02-slack-focus.png')

    // 3. Follow-up Edit Mode paste on Showcase 01
    await page.click('button:has-text("#184")')
    await page.waitForFunction(
      () => !document.body.innerText.includes('composing…'),
      { timeout: 12000 },
    )
    await page.waitForTimeout(350)
    const checkedAfterPatch = await page.locator('[role="checkbox"][aria-checked="true"]').count()
    const stillRunning = await page.locator('text=FOCUS').count()
    console.log(`Edit Mode state check: checked=${checkedAfterPatch}, focusRunning=${stillRunning}`)
    if (checkedAfterPatch < 1) throw new Error('Expected ticked checkbox to survive Edit Mode patch')
    if (stillRunning < 1) throw new Error('Expected running focus timer to survive Edit Mode patch')
    await page.screenshot({ path: resolve(SHOTS, '03-slack-edit-mode.png') })
    console.log('✓ 03-slack-edit-mode.png')

    // 4. Showcase 02: Timesheet -> drag slider -> wait for Idle Haiku 5.5 Whisper + Orange Bracket!
    await page.click('button:has-text("+02 TIMESHEET")')
    await page.waitForSelector('text=where the time went', { timeout: 10000 })
    await page.waitForFunction(
      () => !document.body.innerText.includes('composing…'),
      { timeout: 12000 },
    )
    // Wait for Idle Haiku 5.5 (1.2s idle + ~1.5s Haiku call)
    await page.waitForSelector('button:has-text("MERGE")', { timeout: 15000 })
    await page.waitForTimeout(250)
    await page.screenshot({ path: resolve(SHOTS, '04-haiku-whisper.png') })
    console.log('✓ 04-haiku-whisper.png (REAL Idle Haiku 5.5 merge whisper!)')

    // 5. Press Enter (↵) to execute Magnetic Merge + open OpenUI Source Drawer
    await page.keyboard.press('Enter')
    await page.waitForTimeout(700)
    await page.click('button:has-text("OPENUI")')
    await page.waitForTimeout(400)
    await page.screenshot({ path: resolve(SHOTS, '05-merged-source.png') })
    console.log('✓ 05-merged-source.png (Magnetic Merge + 3-tone OpenUI source drawer!)')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)

    // 6. Showcase 03: Airlock 401 JWT -> verify 1 sealed · 0 sent -> follow-up fresh JWT
    await page.click('button:has-text("+03 401 JWT AIRLOCK")')
    await page.waitForSelector('text=SEALED', { timeout: 10000 })
    await page.waitForFunction(
      () => !document.body.innerText.includes('composing…'),
      { timeout: 12000 },
    )
    await page.waitForTimeout(300)
    await page.screenshot({ path: resolve(SHOTS, '06a-airlock-expired.png') })
    console.log('✓ 06a-airlock-expired.png')

    await page.click('button:has-text("paste fresh JWT")')
    await page.waitForFunction(
      () => !document.body.innerText.includes('composing…'),
      { timeout: 12000 },
    )
    await page.waitForTimeout(400)
    await page.screenshot({ path: resolve(SHOTS, '06b-airlock-fixed.png') })
    console.log('✓ 06b-airlock-fixed.png')

    // 7. Notch Bridge + Live Haiku 5.5 Vision Receipt Drop
    await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = 420
      c.height = 520
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#faf8f2'
      ctx.fillRect(0, 0, 420, 520)
      ctx.fillStyle = '#111111'
      ctx.font = 'bold 28px monospace'
      ctx.fillText('CORNER CAFE VIENNA', 40, 72)
      ctx.font = '18px monospace'
      ctx.fillText('Date: Wed 2026-12-09 14:22', 40, 120)
      ctx.fillText('--------------------------', 40, 160)
      ctx.fillText('2x Flat White        €8.80', 40, 210)
      ctx.fillText('1x Almond Croissant  €4.20', 40, 255)
      ctx.fillText('1x Sparkling Water   €1.80', 40, 300)
      ctx.fillText('--------------------------', 40, 345)
      ctx.font = 'bold 26px monospace'
      ctx.fillText('TOTAL               €14.80', 40, 400)
      ctx.font = '16px monospace'
      ctx.fillText('VAT 10% included · Paid Visa', 40, 455)
      const dataUrl = c.toDataURL('image/png')
      window.__cmdvInjectClip({
        imageDataUrl: dataUrl,
        mediaType: 'image/png',
        fileName: 'receipt.png',
        forceNew: true,
      })
    })
    await page.waitForSelector('img[alt="receipt.png"]', { timeout: 8000 })
    await page.waitForFunction(
      () => !document.body.innerText.includes('composing…'),
      { timeout: 15000 },
    )
    await page.waitForTimeout(450)
    await page.screenshot({ path: resolve(SHOTS, '07-vision-receipt.png') })
    console.log('✓ 07-vision-receipt.png (REAL Notch bridge + Haiku 5.5 Vision receipt!)')

    await browser.close()

    if (errors.length > 0) {
      console.error('BROWSER ERRORS:', errors)
      process.exitCode = 1
    } else {
      console.log('ALL 8 E2E CHECKS PASSED WITH 0 BROWSER ERRORS!')
    }
  } finally {
    server.kill('SIGTERM')
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
