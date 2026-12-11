import { beforeEach, describe, expect, it } from 'vitest'
import { airlockRedact, containsUnredactedSecret, MASK, maskTextForModel, vault } from '@/core/airlock'
import { parseClip } from '@/core/parse'
import { buildSeedProgram } from '@/core/seed'
import { buildReflexBody, dropMaskedStatements } from '@/brain/outbound'

// Made-up values, built here so that no real-looking secret sits in the repository.
const mix = (n: number, salt: number) =>
  Array.from({ length: n }, (_, i) => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[(i * 31 + salt * 7 + ((i * i) % 13)) % 56]).join('')

const body = (raw: string) => {
  const clip = parseClip(raw, 'c1', undefined, new Date('2026-12-11T10:00:00Z'))
  const seed = buildSeedProgram('k1', clip)
  return {
    clip,
    seed,
    sent: JSON.stringify(
      buildReflexBody({ benchId: 'k1', clipId: 'c1', mode: 'initial', redactedText: clip.redactedText, currentProgram: seed.program, parsed: clip.parsed }),
    ),
  }
}

describe('airlock: detection carried over from the engine', () => {
  beforeEach(() => vault.clear())

  it('seals secrets the six old shapes did not cover, with the app placeholders and the value in the vault', () => {
    const a = mix(19, 1)
    const cases: Array<[string, string]> = [
      [`the staging admin password is ${a} , keep it in the team`, a],
      [`пароль от тестовой админки: ${a}`, a],
      [`Das Kennwort fürs Gästebuch ist jetzt „Eichhorn7“. Der Benutzername bleibt gleich.`, 'Eichhorn7'],
      [`DATABASE_URL=postgres://app:${a}@db.internal:5432/main`, a],
      [`rtsp://watch:${a}@nest.invalid:554/live/main`, a],
      [`STRIPE_SECRET_KEY=sk_live_${mix(24, 2)}`, `sk_live_${mix(24, 2)}`],
      [`Postmark server token (inbound mail stream)\n3f1c2a9e-7b4d-4c1e-9a2f-5d6e7f8a9b0c`, '3f1c2a9e-7b4d-4c1e-9a2f-5d6e7f8a9b0c'],
      [`CREATE USER 'bons'@'localhost' IDENTIFIED BY '${a}';`, a],
    ]
    for (const [raw, value] of cases) {
      vault.clear()
      const out = airlockRedact(raw, 'c1')
      expect(out.secrets.length, raw).toBeGreaterThan(0)
      expect(out.redactedText, raw).not.toContain(value)
      expect(out.redactedText, raw).toMatch(/⟦s\d+:[a-z_]+⟧/)
      expect(Object.values(out.vaultMap).some((v) => v.value.includes(value)), raw).toBe(true)
    }
  })

  it('leaves look-alikes alone', () => {
    for (const raw of [
      'Bisect finished\nfirst bad commit: 8c8fcded45889f0a79fb3a169f1625eee8d1ee58',
      'Public key for verifying releases\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPLSf6GR3haSLC+Yd9r7awT/ZBGbT/zhHt3P0kmtkkAb seed-library',
      'Token preview: ghp_****9f2c\nVisibility: suffix only',
      'Missing environment variable $GITHUB_TOKEN',
      'please rotate the API token for acme/api#412 by Friday, ~2h, see PLAT-1234',
      "src/auth.ts(42,10): error TS2345: Argument of type 'SessionPayload | undefined' is not assignable.",
    ]) {
      vault.clear()
      expect(airlockRedact(raw, 'c1').secrets, raw).toHaveLength(0)
    }
  })
})

describe('outbound: what leaves the browser for a model', () => {
  beforeEach(() => vault.clear())

  it('carries no sealed value and passes the server check after sealing', () => {
    const a = mix(19, 3)
    for (const raw of [
      `hey, the staging db password is ${a} please do not share`,
      `mongosh 'mongodb+srv://pollen:${a}@meadow.invalid/surveys?retryWrites=true'`,
      `export GITLAB_TOKEN=glpat-${mix(20, 4)}\ncurl -H "X-Thing: ${a}" https://ex.invalid/api`,
    ]) {
      vault.clear()
      const { sent } = body(raw)
      expect(sent, raw).not.toContain(a)
      expect(containsUnredactedSecret(sent), raw).toBe(false)
    }
  })

  it('masks a machine-made string the rules did not recognise, in the outbound copy only', () => {
    const a = mix(18, 5)
    // nothing around it says what it is, so no rule seals it
    const raw = `Reminder for the night shift: the cabinet by the door opens with ${a}, ask Dana if it sticks.`
    const { clip, sent } = body(raw)
    expect(clip.parsed.secrets).toHaveLength(0)
    expect(clip.redactedText).toContain(a)
    expect(sent).not.toContain(a)
    expect(sent).toContain(MASK)
  })

  it('keeps links, ticket ids and identifiers readable for the model', () => {
    const text = 'see https://github.com/lumen-hq/ai-chat-kit/pull/412 and PLAT-1234; Utf8JsonReader.Read() threw in getUserById2'
    expect(maskTextForModel(text)).toBe(text)
  })

  it('refuses a body that still carries a secret, and reads a program only through its string literals', () => {
    const a = mix(19, 6)
    expect(containsUnredactedSecret(JSON.stringify({ redactedText: `the admin password is ${a}` }))).toBe(true)
    expect(containsUnredactedSecret(JSON.stringify({ currentProgram: 'k1_key = SecretChip("s1", "API key")\nk1_root = Bench([k1_key])' }))).toBe(false)
    expect(containsUnredactedSecret(JSON.stringify({ redactedText: 'postgres://⟦s1:token⟧@db.internal:5432/main' }))).toBe(false)
  })

  it('drops a statement of a model patch that echoes the mask', () => {
    const patch = `k1_gist = Text("Ship it", "body")\nk1_note = Text("key ${MASK}", "body")`
    expect(dropMaskedStatements(patch)).toBe('k1_gist = Text("Ship it", "body")')
  })
})
