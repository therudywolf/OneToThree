#!/usr/bin/env node
/**
 * Takes the README screenshots from a real, empty local OneToThree instance.
 *
 *   1. Start a throwaway stack:  npm run lite   (pick "Just this computer", any free port)
 *   2. node tools/make-screenshots.mjs http://localhost:18443
 *   3. Tear the stack down:      docker compose --env-file .env.lite -f docker-compose.lite.yml down -v
 *
 * What it does: registers invented users (maria, oleg, dasha, pavel) through the
 * login page, creates a group and three direct chats, types the messages through
 * the composer, then captures docs/img/chat.png (desktop), docs/img/verify.png
 * (the conversation's safety number) and docs/img/mobile.png (phone viewport).
 *
 * Needs an EMPTY instance (the handles are fixed) and the system Chrome (channel
 * "chrome"; set SHOT_CHANNEL=msedge for Edge). Nothing is downloaded. Passphrases
 * are random per run and never written anywhere. `playwright-core` is already in
 * the workspace through client's devDependencies.
 */
/* global localStorage -- used inside page.evaluate and addInitScript, which run in the browser */
import { chromium } from 'playwright-core'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = (process.argv[2] || process.env.SHOT_BASE_URL || 'http://localhost:8443').replace(/\/$/, '')
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'img')
const CHANNEL = process.env.SHOT_CHANNEL || 'chrome'
const SLOW = Number(process.env.SHOT_SLOW_MS || 0)

const PASS = () => randomBytes(12).toString('base64url')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const log = (m) => console.log(`[shots] ${m}`)

async function newUser(browser, handle) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'en-US',
    timezoneId: 'Europe/Berlin',
    colorScheme: 'dark',
    serviceWorkers: 'block',
    baseURL: BASE,
  })
  // The client defaults to Russian whatever the browser says (client/src/store/localeStore.ts),
  // so pin English the way the language switch does: same key, same shape.
  await context.addInitScript(() => {
    if (!localStorage.getItem('fm_linguistic_config')) {
      localStorage.setItem('fm_linguistic_config', JSON.stringify({ state: { module: 'en' }, version: 0 }))
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(180_000)
  const pass = PASS()
  await register(page, handle, pass)
  return { handle, pass, context, page }
}

async function register(page, handle, pass) {
  await page.goto('/login')
  await page.locator('#username').waitFor({ state: 'visible' })
  await sleep(1500) // let React hydrate before the form is touched
  await page
    .getByRole('button', { name: /Create account|Новое устройство|New device/i })
    .first()
    .click()
  for (let i = 0; i < 5; i += 1) {
    await page.locator('#username').fill(handle)
    await page.locator('#password').fill(pass)
    await page.locator('#confirmPassword').fill(pass)
    if ((await page.locator('#username').inputValue()) === handle) break
    await sleep(400)
  }
  await page.getByRole('button', { name: /Register|REGISTER/i }).first().click()

  const backup = page.getByText(/Save your account backup|Backup Key/i)
  if (await backup.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false)) {
    const dl = page.waitForEvent('download', { timeout: 8_000 }).catch(() => null)
    await page.getByRole('button', { name: /Download backup/i }).click()
    await dl
    const box = page.getByRole('checkbox').first()
    if (await box.isVisible().catch(() => false)) await box.check().catch(() => {})
    await page
      .getByRole('button', { name: /saved my backup|set up recovery|I SAVED A COPY|CONTINUE/i })
      .first()
      .click()
    const later = page.getByRole('button', { name: /set this up later/i })
    if (await later.isVisible({ timeout: 6_000 }).catch(() => false)) await later.click()
  }
  await unlockVault(page, pass)
  await page.waitForURL(/\/($|\?)/).catch(() => page.goto('/'))
  const id = await userId(page)
  await page.evaluate((u) => localStorage.setItem(`p13:onboarded:${u}`, '1'), id)
  const skip = page.getByRole('button', { name: /^Skip$/i })
  if (await skip.waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false)) await skip.click()
  await page.evaluate(async () => {
    await fetch('/api/users/me', {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_discoverable: true }),
    })
  })
  log(`registered ${handle}`)
}

async function unlockVault(page, pass) {
  const dlg = page.getByRole('dialog', { name: /Key vault/i })
  if (!(await dlg.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))) return
  await page.locator('#vault-pin').fill(pass)
  await page.getByRole('button', { name: /UNLOCK/i }).click()
  await dlg.waitFor({ state: 'hidden' })
}

async function userId(page) {
  for (let i = 0; i < 180; i += 1) {
    const r = await page.evaluate(async () => {
      const x = await fetch('/api/auth/me', { credentials: 'include' })
      return x.ok ? (await x.json()).user?.id : null
    })
    if (r) return r
    await sleep(500)
  }
  throw new Error('no session after register')
}

/** A full page load locks the vault again: a password prompt shows up before the list does. */
async function goTo(page, url, pass, ready) {
  await page.goto(url)
  for (let i = 0; i < 60; i += 1) {
    if (await ready.isVisible().catch(() => false)) return
    const pin = page.locator('#vault-pin, input[type="password"]').first()
    if (await pin.isVisible().catch(() => false)) {
      await pin.fill(pass)
      await page.getByRole('button', { name: /UNLOCK|Sign In/i }).first().click()
    }
    await sleep(1000)
  }
  await ready.waitFor({ state: 'visible' })
}

const openChat = (page, chatId, pass) => goTo(page, `/?chat=${chatId}`, pass, page.locator('form textarea'))
const goHome = (page, pass) => goTo(page, '/', pass, page.getByPlaceholder(/Search/i).first())

async function directChat(from, to) {
  return from.page.evaluate(async (peer) => {
    const r = await fetch('/api/chats', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'direct_e2e', member_ids: [peer] }),
    })
    if (!r.ok) throw new Error(`chat create ${r.status}`)
    return (await r.json()).chat.id
  }, await userId(to.page))
}

async function say(sender, receiver, text) {
  const form = sender.page.locator('form').filter({ has: sender.page.locator('textarea') })
  await form.locator('textarea').fill(text)
  const send = sender.page.getByRole('button', { name: /send/i }).last()
  await send.waitFor({ state: 'visible' })
  await send.click()
  await sender.page.getByText(text, { exact: true }).first().waitFor({ state: 'visible' })
  if (receiver) await receiver.page.getByText(text, { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
  if (SLOW) await sleep(SLOW)
  await sleep(1200) // distinct timestamps, and the client persists each message before the next
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const browser = await chromium.launch({
    channel: CHANNEL,
    args: ['--host-resolver-rules=MAP localhost 127.0.0.1'],
  })
  const users = []
  try {
    // Key derivation in the browser is CPU-bound, so register the four people side by side.
    const [maria, oleg, dasha, pavel] = await Promise.all(
      ['maria', 'oleg', 'dasha', 'pavel'].map((h) => newUser(browser, h).then((u) => (users.push(u), u)))
    )

    // Direct chat Dasha <-> Maria (older, shows up lower in the list).
    const dm = await directChat(dasha, maria)
    await openChat(dasha.page, dm, dasha.pass)
    await openChat(maria.page, dm, maria.pass)
    await say(dasha, maria, 'Do you still have the spare tent pegs?')
    await say(maria, dasha, 'Yes, two bags. I will bring them on Saturday.')

    // Direct chat Pavel <-> Maria.
    const pm = await directChat(pavel, maria)
    await openChat(pavel.page, pm, pavel.pass)
    await openChat(maria.page, pm, maria.pass)
    await say(pavel, maria, 'Sent you the track for the ridge loop.')

    // Group "Trail crew" created from the UI by Maria.
    await goHome(maria.page, maria.pass)
    await maria.page.getByRole('button', { name: /^New$/i }).first().click()
    await maria.page.getByRole('button', { name: /New Group/i }).click()
    await maria.page.locator('#grp-name').fill('Trail crew')
    for (const u of [oleg, dasha, pavel]) {
      await maria.page.locator('#grp-radar').fill(u.handle)
      await maria.page.getByRole('dialog').getByRole('button', { name: u.handle }).first().click()
    }
    await maria.page.getByRole('dialog').getByRole('button', { name: /^Create$/i }).click()
    await maria.page.getByText('Trail crew').first().waitFor({ state: 'visible', timeout: 30_000 })
    await sleep(2000)
    for (const u of [oleg, dasha, pavel]) {
      await goHome(u.page, u.pass)
      await u.page.getByText('Trail crew').first().click()
      await u.page.locator('form textarea').waitFor({ state: 'visible' })
    }
    await maria.page.getByText('Trail crew').first().click()
    await maria.page.locator('form textarea').waitFor({ state: 'visible' })
    await say(maria, oleg, 'Meeting point is the north parking lot, 7:00.')
    await say(dasha, maria, 'I am in. Bringing sandwiches.')
    await say(pavel, maria, 'Running ten minutes late, start without me.')

    // Main conversation: Maria <-> Oleg.
    const mo = await directChat(oleg, maria)
    await openChat(oleg.page, mo, oleg.pass)
    await openChat(maria.page, mo, maria.pass)
    await say(oleg, maria, 'Saturday trip is on? The forecast says dry until Sunday noon.')
    await say(maria, oleg, 'Yes. Leaving at 7, taking the long loop through the pine ridge.')
    await say(oleg, maria, 'Good. I will bring the stove and the big thermos.')
    await say(maria, oleg, 'Can you also grab the map with the creek crossings? Mine got wet last time.')
    await say(oleg, maria, 'Got it. I will send the route file tonight.')
    await say(maria, oleg, 'Thanks, see you at the trailhead.')

    // Desktop shot.
    await openChat(maria.page, mo, maria.pass)
    const later = maria.page.getByRole('button', { name: /^Later$/ })
    if (await later.isVisible({ timeout: 3_000 }).catch(() => false)) await later.click() // key-backup banner
    // After a reload the list and the history decrypt asynchronously: wait for them, not for a timer.
    await maria.page.getByText('Thanks, see you at the trailhead.').last().waitFor({ state: 'visible' })
    await maria.page.getByText('Saturday trip is on?').first().waitFor({ state: 'visible' })
    await maria.page.getByText('Trail crew').first().waitFor({ state: 'visible' })
    await maria.page.mouse.move(640, 790) // no hover toolbar on a bubble
    await sleep(2500)
    await maria.page.screenshot({ path: join(OUT, 'chat.png') })
    log('docs/img/chat.png')

    // Verification: the safety number of this conversation ("Security info" in the chat header).
    await maria.page.getByRole('button', { name: 'Security info' }).click()
    await sleep(3000)
    await maria.page.screenshot({ path: join(OUT, 'verify.png') })
    log('docs/img/verify.png')
    await maria.page.keyboard.press('Escape')
    await sleep(500)

    // Phone: same account, same session, phone-sized viewport (no reload, a reload locks the vault).
    await maria.page.setViewportSize({ width: 390, height: 844 })
    await sleep(3000)
    await maria.page.mouse.move(195, 10)
    await maria.page.screenshot({ path: join(OUT, 'mobile.png') })
    log('docs/img/mobile.png')
  } catch (e) {
    if (process.env.SHOT_DEBUG) {
      mkdirSync(process.env.SHOT_DEBUG, { recursive: true })
      for (const u of users) {
        await u.page.screenshot({ path: join(process.env.SHOT_DEBUG, `${u.handle}.png`) }).catch(() => {})
        console.error(`--- ${u.handle}
${(await u.page.locator('body').innerText().catch(() => '')).slice(0, 600)}`)
      }
    }
    throw e
  } finally {
    for (const u of users) await u.context.close().catch(() => {})
    await browser.close()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
