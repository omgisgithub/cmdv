import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('/Users/boxyk/.t3/projects/burn-chat/node_modules/playwright/index.js')

const ROOT = resolve(import.meta.dirname, '..')
// SHOTS_DIR lets a run write somewhere else than the committed screenshots.
const SHOTS = process.env.SHOTS_DIR ? resolve(process.env.SHOTS_DIR) : resolve(ROOT, 'docs/screenshots')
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
  mkdirSync(SHOTS, { recursive: true })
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
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    const page = await context.newPage()
    const errors = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
    })
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    // DEBUG_API=1 prints what the idle pass answered, to see why a suggestion did or did not appear.
    if (process.env.DEBUG_API) {
      page.on('response', async (res) => {
        const which = res.url().includes('/api/consolidate') ? 'consolidate' : res.url().includes('/api/reflex') ? 'reflex' : null
        if (!which) return
        const body = await res.text().catch(() => '')
        const shown = which === 'reflex' ? (body.match(/event:\s*done\s*\ndata:\s*(.*)/)?.[1] ?? body) : body
        console.log(`  ${which} -> ${shown.slice(0, 900)}`)
      })
    }

    const shot = async (name) => {
      await page.screenshot({ path: resolve(SHOTS, name) })
      console.log(`✓ ${name}`)
    }
    /** Wait until the model has finished composing the visible bench and the drawing has ended. */
    const settle = async (timeout = 15000) => {
      await page.waitForTimeout(250)
      await page.waitForFunction(() => !document.querySelector('[data-composing]'), { timeout })
      await page.waitForTimeout(1900)
    }
    const example = async (label) => {
      if ((await page.locator('.demo-row').count()) === 0) await page.click('button:has-text("Examples")')
      await page.click(`.demo-row button:has-text("${label}")`)
    }
    /** A real paste event on the document, as ⌘V sends it. */
    const paste = async (text) => {
      await page.evaluate((t) => {
        const dt = new DataTransfer()
        dt.setData('text/plain', t)
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      }, text)
    }
    /** The strip of numbers at the foot must be whole inside the window, however tall the bench is. */
    const proofInView = async (where) => {
      const box = await page.evaluate(() => {
        const r = document.querySelector('.proof').getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, h: window.innerHeight }
      })
      if (box.top < 0 || box.bottom > box.h + 0.5) throw new Error(`The proof strip is cut off on ${where}: ${JSON.stringify(box)}`)
    }

    // 1. Empty screen: the key and the three examples
    await page.goto(BASE, { waitUntil: 'networkidle' })
    await page.waitForSelector('text=Paste anything.')
    await page.waitForTimeout(1800)
    await shot('01-empty-keycap.png')
    await page.keyboard.press('2')
    await page.waitForTimeout(1800)
    await shot('01b-empty-timesheet.png')
    await page.keyboard.press('3')
    await page.waitForTimeout(1800)
    await shot('01c-empty-request.png')
    await page.keyboard.press('1')
    await page.waitForTimeout(300)

    // 2. Slack message: start the focus timer and tick a step
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-timer-toggle]', { timeout: 10000 })
    await settle()
    // The issue is a real one: the link opens it, and the plan is written from what it says.
    const issueHref = await page.locator('a:has-text("Open on GitHub")').first().getAttribute('href')
    if (issueHref !== 'https://github.com/thesysdev/openui/issues/1869') throw new Error(`Unexpected issue link: ${issueHref}`)
    const issueTitle = (await page.locator('.sub.title').first().innerText()).trim()
    const steps = await page.locator('.steps-list li').allInnerTexts()
    console.log(`Issue: "${issueTitle}"`)
    console.log(`Plan: ${JSON.stringify(steps)}`)
    // The steps come from this issue: nothing borrowed from another example (a file from a stack trace, say).
    if (/format\.ts|formatInvoice|summary\.ts|buildSummary/.test(steps.join(' '))) throw new Error('The plan names files that are not in the issue')
    // One bench has nothing to be compared with: the idle pass stays out, and adds no note under the issue.
    await page.waitForTimeout(4500)
    const lone = await page.locator('section.sheet:not([hidden])').innerText()
    if (/Checking your other pastes/.test(await page.locator('.proof').innerText())) throw new Error('The idle pass ran on a single bench')
    if (/left of the 4h budget/i.test(lone)) throw new Error('A note under the issue restates the budget')
    if (issueTitle.length < 12) throw new Error('Expected the title of the issue from GitHub')
    if (steps.some((t) => /review scope|implement fix|verify & ship/i.test(t))) throw new Error('The plan is still the generic one')
    if (steps.join(' ') === 'Read #1869 and reproduce it Fix it and cover the edge cases Open a PR and reply') {
      throw new Error('The plan was not rewritten from the issue')
    }
    await proofInView('the task bench')
    await shot('02a-slack-bench.png')
    await page.click('[data-timer-toggle]')
    await page.waitForTimeout(1200)
    await page.locator('[role="checkbox"]').first().click()
    await page.waitForTimeout(400)
    await shot('02-slack-focus.png')

    // 3. A second paste onto the same bench keeps the running timer and the ticked step
    await example('The client update')
    await settle()
    const checkedAfterPatch = await page.locator('[role="checkbox"][aria-checked="true"]').count()
    const toggleText = (await page.locator('[data-timer-toggle]').first().innerText()).trim()
    console.log(`Second paste state check: checked=${checkedAfterPatch}, timer button="${toggleText}"`)
    if (checkedAfterPatch < 1) throw new Error('Expected the ticked step to survive the second paste')
    if (!/pause/i.test(toggleText)) throw new Error('Expected the running timer to survive the second paste')
    // The second paste moves the budget to 6h and adds #1896: the meter and the plan must say so too.
    const sheetText = await page.locator('section.sheet:not([hidden])').innerText()
    if (!/of 6h/.test(sheetText) || /of 4h/.test(sheetText)) throw new Error('The meter did not follow the new budget')
    const planAfter = await page.locator('section.sheet:not([hidden]) [role="checkbox"]').evaluateAll((els) => els.map((el) => (el.closest('label, li, div')?.textContent ?? '').trim()))
    console.log(`Plan after the second paste: ${JSON.stringify(planAfter)}`)
    if (!/1896|Slider/.test(planAfter.join(' '))) throw new Error('The plan does not mention the second issue')
    if (/`/.test(sheetText)) throw new Error('An issue title still shows Markdown code ticks')
    await shot('03-slack-edit-mode.png')

    // 4. Timesheet rows: the idle pass finds that the two pastes belong together
    await example('Timesheet rows')
    await page.waitForSelector('text=Where the time went', { timeout: 10000 })
    await settle()
    // A timesheet is arithmetic: no model pass, and no recap tile next to the invoice.
    if ((await page.locator('section.sheet:not([hidden]) .tile h3:has-text("Summary"), section.sheet:not([hidden]) :text-is("Summary")').count()) > 0) throw new Error('The timesheet grew a Summary tile')
    await shot('04a-timesheet.png')
    await page.waitForSelector('.tip button:has-text("Merge"), .tip button:has-text("Fold in")', { timeout: 20000 })
    await page.waitForTimeout(900)
    await shot('04-haiku-whisper.png')

    // 5. Enter merges the two benches; the OpenUI Lang behind the result
    await page.keyboard.press('Enter')
    await page.waitForTimeout(2200)
    await shot('05a-merged.png')
    await page.click('button:has-text("Show the numbers")')
    await page.click('button:has-text("View the OpenUI Lang")')
    await page.waitForTimeout(600)
    await shot('05-merged-source.png')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await page.click('button:has-text("Fewer numbers")')

    // 6. Failing request: the token is sealed, then a fresh one is pasted
    await example('Failing request')
    await page.waitForSelector('text=stays here', { timeout: 10000 })
    await settle()
    await shot('06a-airlock-expired.png')

    await proofInView('the failing request')

    await example('A fresh token')
    await settle()
    await page.waitForSelector('button:has-text("Copy curl with new token")', { timeout: 5000 })
    await proofInView('the fixed request')
    await shot('06b-airlock-fixed.png')
    await page.click('button:has-text("Copy curl with new token")')
    await page.waitForSelector('.proof .said:has-text("Copied the request")', { timeout: 3000 })
    const rebuilt = await page.evaluate(() => navigator.clipboard.readText())
    if (!/^curl /.test(rebuilt) || !/Bearer eyJ/.test(rebuilt) || rebuilt.includes('⟦')) {
      throw new Error(`The copied request is not a rebuilt curl: ${rebuilt.slice(0, 80)}`)
    }
    console.log('Fresh token: the copy button is there and the request is rebuilt with it')

    // 7. A dropped photo (through the same bridge the notch shell uses)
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
    await settle(20000)
    await shot('07-vision-receipt.png')

    // 8. Narrow window: one column, no pen lines
    await page.setViewportSize({ width: 430, height: 900 })
    await page.waitForTimeout(600)
    await shot('08-narrow.png')

    // 9. Other kinds of paste, each as a real paste event on a clean screen
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.click('button:has-text("Clear")')
    await page.waitForSelector('text=Paste anything.')

    await paste(
      [
        'Launch sync, Tuesday',
        'Attendees: Maya, Tom, Priya',
        '',
        'Decisions:',
        '- Ship the pricing page on Friday 5pm CET',
        '- Keep the launch budget at €4,500',
        '',
        'Action items:',
        '- Maya to send the final copy to legal',
        '- Tom to fix the checkout redirect on mobile',
        '- Priya to book the demo slot with Acme',
      ].join('\n'),
    )
    await page.waitForSelector('text=Action items', { timeout: 8000 })
    await settle()
    await page.waitForSelector('button:has-text("Copy reply")')
    // The date and the amount are the loud values, marked in the pasted text; the names are context, not marked.
    const noteMarks = await page.locator('section.sheet:not([hidden]) .receipt .rc-mk').allInnerTexts()
    if (!noteMarks.includes('Friday 5pm CET') || !noteMarks.includes('€4,500')) throw new Error(`Expected the deadline and the budget marked in the pasted notes (marked: ${noteMarks.join(' | ')})`)
    await proofInView('the notes bench')
    await shot('09-notes.png')
    await page.click('button:has-text("Copy reply")')
    await page.waitForSelector('.proof .said:has-text("Copied")', { timeout: 3000 })

    await paste('0 9 * * 1-5 /usr/local/bin/backup.sh --full')
    await page.waitForSelector('text=Next 5 runs', { timeout: 8000 })
    await settle()
    await page.waitForSelector('text=At 09:00, Monday to Friday')
    if ((await page.locator('.tbl tbody tr').count()) !== 5) throw new Error('Expected five runs of the schedule')
    await shot('10-cron.png')

    await paste(
      [
        "TypeError: Cannot read properties of undefined (reading 'total')",
        '    at formatInvoice (/app/src/billing/format.ts:42:27)',
        '    at buildSummary (/app/src/billing/summary.ts:18:12)',
        '    at Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)',
        '    at processTicksAndRejections (node:internal/process/task_queues:95:5)',
      ].join('\n'),
    )
    await page.waitForSelector('text=Where it broke', { timeout: 8000 })
    await settle()
    await page.waitForSelector('text=Likely cause')
    await shot('11-stack-trace.png')

    await paste(['--ink: #15161C;', '--paper: #FFFFFF;', '--sky: #9BD8FF;', '--lilac: #D9C7FF;', '--lime: #C9F36A;'].join('\n'))
    await page.waitForSelector('.swatches .sw', { timeout: 8000 })
    await settle()
    if ((await page.locator('.swatches .sw').count()) !== 5) throw new Error('Expected five swatches')
    await page.waitForSelector('text=Best contrast')
    await shot('12-palette.png')

    await paste(['Item\tQty\tPrice', 'Design system audit\t1\t€1,800.00', 'Landing page build\t1\t€2,400.00', 'Illustration set\t6\t€120.00', 'Hosting, 12 months\t12\t€19.00'].join('\n'))
    await page.waitForSelector('text=Where the money goes', { timeout: 8000 })
    await settle()
    await page.waitForSelector('[aria-label="Total: €5,148.00"]')
    if ((await page.locator('section.sheet:not([hidden]) [aria-label^="Invoice:"]').count()) > 0) throw new Error('A price list must not become an invoice for hours')
    await proofInView('the price list')
    await shot('13-price-list.png')

    // 9b. One-line asks typed by hand, in two languages: the rules read the date, the zone, the ticket and the
    // effort; a model reads the rest. Each must come out as a task, with nothing that only repeats the paste.
    const ask = async (text, name, expect) => {
      await page.click('button:has-text("Clear")')
      await page.waitForSelector('text=Paste anything.')
      await paste(text)
      await page.waitForSelector('.proof')
      // What the rules alone drew, before any model answered.
      const first = await page.evaluate(() => Array.from(document.querySelectorAll('section.sheet:not([hidden]) [data-cmdv-tile] .label')).map((n) => n.textContent))
      for (const label of expect.first) if (!first.includes(label)) throw new Error(`"${name}": the rules alone did not draw the ${label} tile (drew ${first.join(', ') || 'nothing'})`)
      await settle()
      const sheet = page.locator('section.sheet:not([hidden])')
      const said = await sheet.innerText()
      const marks = await sheet.locator('.receipt [data-fact]').allInnerTexts()
      for (const mark of expect.marks) if (!marks.includes(mark)) throw new Error(`"${name}": "${mark}" is not marked in the pasted text (marked: ${marks.join(' | ')})`)
      for (const want of expect.says) if (!said.includes(want)) throw new Error(`"${name}": the bench does not say "${want}"`)
      if (/Scope it|Do the work|Here is what I took away|Tell me if I missed anything/.test(said)) throw new Error(`"${name}": the bench shows filler: ${said.slice(0, 300)}`)
      if ((await sheet.locator('[data-cmdv-tile] .label', { hasText: /^(Task|Reply)$/ }).count()) > 0) throw new Error(`"${name}": a one-line ask got a Task or a Reply tile`)
      const proof = await page.locator('.proof p').innerText()
      if (!/^Drawn by rules in your browser in /.test(proof)) throw new Error(`"${name}": the foot does not say what the rules did: ${proof}`)
      if (!/(Read|Checked|Finished) by \S+ in |No model answered/.test(proof)) throw new Error(`"${name}": the foot does not say what the model did: ${proof}`)
      console.log(`${name}: ${first.join(', ')} by rule; then ${proof.replace(/\s+/g, ' ')}`)
      await shot(`${name}.png`)
    }
    await ask('Созвон перенесли на пятницу 14:30 МСК, подготовь слайды за 2 часа', '17-ask-russian', {
      first: ['Deadline', 'Focus timer'],
      marks: ['пятницу 14:30 МСК', '2 часа'],
      says: ['пятницу 14:30 МСК', 'of 2h'],
    })
    await ask('EOD Friday pls — JIRA-2291, estimate 3d', '18-ask-ticket', {
      first: ['Deadline', 'Ticket', 'Estimate'],
      marks: ['EOD Friday', 'JIRA-2291', '3d'],
      says: ['18:00', 'JIRA-2291', 'days'],
    })
    await ask('Can you review the PR by tomorrow 10am CET? acme/web#4521, should take ~45m', '19-ask-private-repo', {
      first: ['Deadline', 'Issue', 'Focus timer'],
      marks: ['tomorrow 10am CET', 'acme/web#4521', '45m'],
      says: ['#4521', 'Private, or not on GitHub', 'of 45m'],
    })
    // A second paste that only happens to mention an update is a paste of its own, not a change to the bench on screen.
    await paste('Quick update for the client: the landing page copy is ready for review.')
    await settle()
    if ((await page.locator('nav.tabs button.tab').count()) !== 2) throw new Error('A new paste that mentions an update was folded into the bench on screen')
    // With several pastes open the idle pass may suggest a merge; it must not write notes under the tiles.
    await page.waitForTimeout(4500)
    if (/of focus left|left before the deadline|left of the/.test(await page.locator('section.sheet:not([hidden])').innerText())) throw new Error('The idle pass wrote a note that restates the tiles')

    // 10. The notch panel: 880 by 562, a black island with the same marks
    const notch = await context.newPage()
    notch.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`notch console.error: ${msg.text()}`)
    })
    notch.on('pageerror', (err) => errors.push(`notch pageerror: ${err.message}`))
    await notch.setViewportSize({ width: 880, height: 562 })
    await notch.goto(`${BASE}/?surface=notch`, { waitUntil: 'networkidle' })
    await notch.waitForSelector('text=Paste anything.')
    const notchBg = await notch.evaluate(() => getComputedStyle(document.body).backgroundColor)
    if (notchBg !== 'rgb(0, 0, 0)') throw new Error(`The notch panel is not black: ${notchBg}`)
    await notch.waitForTimeout(1800)
    // The first screen fits the panel whole: nothing to scroll, the button to try the example in view.
    const notchFit = await notch.evaluate(() => {
      const btn = [...document.querySelectorAll('.ex .actions button')].at(-1)
      return { page: document.documentElement.scrollHeight, view: window.innerHeight, btnBottom: btn ? Math.round(btn.getBoundingClientRect().bottom) : -1 }
    })
    console.log(`Notch first screen: page ${notchFit.page}px in a ${notchFit.view}px panel, button ends at ${notchFit.btnBottom}px`)
    if (notchFit.page > notchFit.view || notchFit.btnBottom < 0 || notchFit.btnBottom > notchFit.view) throw new Error('The notch first screen does not fit the panel')
    await notch.screenshot({ path: resolve(SHOTS, '14-notch-empty.png') })
    console.log('✓ 14-notch-empty.png')
    await notch.keyboard.press('Enter')
    await notch.waitForSelector('[data-timer-toggle]', { timeout: 10000 })
    await notch.waitForTimeout(250)
    await notch.waitForFunction(() => !document.querySelector('[data-composing]'), { timeout: 15000 })
    await notch.waitForTimeout(1900)
    const proofBox = await notch.evaluate(() => {
      const r = document.querySelector('.proof')?.getBoundingClientRect()
      return r ? { height: Math.round(r.height), bottom: Math.round(r.bottom), view: window.innerHeight } : null
    })
    if (!proofBox || proofBox.height > 52 || proofBox.bottom > proofBox.view + 1) throw new Error(`The notch proof line is not one whole line: ${JSON.stringify(proofBox)}`)
    const notchPlan = await notch.locator('section.sheet:not([hidden])').innerText()
    if (/format\.ts|formatInvoice/.test(notchPlan)) throw new Error('The notch plan names files that are not in the issue')
    await notch.screenshot({ path: resolve(SHOTS, '15-notch-task.png') })
    console.log('✓ 15-notch-task.png')
    await notch.close()

    await browser.close()

    if (errors.length > 0) {
      console.error('BROWSER ERRORS:', errors)
      process.exitCode = 1
    } else {
      console.log('ALL E2E CHECKS PASSED WITH 0 BROWSER ERRORS')
    }
  } finally {
    server.kill('SIGTERM')
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
