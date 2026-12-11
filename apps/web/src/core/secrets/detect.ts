// GENERATED from cmdv-engine/src/airlock.ts by cmdv-engine/scripts/port-secrets-to-app.mjs. Do not edit here.
import type { ParsedSecret } from '../types'
import { credentialContextHits, looksMachineMadeLoose, maskCredentialLines, maskCredentialLiterals } from './cred-context'
import { gitleaksHits, shannonEntropy } from './gitleaks'

export interface SecretHit {
  start: number
  end: number
  value: string
  kind: ParsedSecret['kind']
  label: string
  alg?: string
  claimNames?: string[]
  expIso?: string | null
  expired?: boolean
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GIT_SHA_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i

export function isPlaceholderSecret(raw: string): boolean {
  const v = raw.trim()
  if (!v) return true
  if (/[⟦⟧]/.test(v)) return true
  if (/^(?:\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]+\}|\{\{[^}]+\}\}|<[^>]+>|%[A-Z0-9_]+%)$/.test(v)) {
    return true
  }
  if (v.includes('...') || v.includes('…')) return true
  if (/^(.)\1{4,}$/.test(v)) return true
  if (/^\*+[A-Za-z0-9]{0,4}$/.test(v) || /^[A-Za-z0-9_-]{0,12}\*{4,}/.test(v)) return true

  const lower = v.toLowerCase()
  if (
    /^(?:changeme|change[_-]?me|replace[_-]?me|placeholder|example|sample|dummy|fake|todo|tbd|none|null|undefined|true|false|password|passwd|pwd|secret|token|apikey|api[_-]?key|my[_-]?secret|test|demo|redacted|masked|hidden|censored|your[_-]?key|your[_-]?token|your[_-]?secret|your[_-]?password)$/.test(
      lower,
    )
  ) {
    return true
  }
  if (
    /^(?:your|my|insert|put|enter|paste|replace|sample|example|fake|dummy)[_-]?(?:api[_-]?|secret[_-]?|access[_-]?|auth[_-]?|private[_-]?|bot[_-]?|webhook[_-]?)?(?:key|token|secret|pass(?:word)?|cred|webhook|value|string)(?:[_-]?here)?$/i.test(
      v,
    )
  ) {
    return true
  }
  if (/^(?:xxx+|yyy+|zzz+|abc123|123456(?:7890?)?)$/i.test(lower)) return true

  const afterPrefix = v.replace(
    /^(?:sk-ant-(?:api\d+-|admin\d+-|oat\d+-)?|sk-(?:proj-|svcacct-|admin-|live-|test-)?|sk_(?:live|test)_|rk_(?:live|test)_|whsec_|csk-|gsk_|gh[pousr]_|github_pat_|glpat-|xox[bpoaser]-|AIza|hf_|npm_|pypi-|lin_api_|pplx-|xai-|sbp_|re_|sntrys_|sntryu_|dop_v1_|shpat_|ntn_)/,
    '',
  )
  if (afterPrefix !== v) {
    if (!afterPrefix || /^(.)\1{4,}$/.test(afterPrefix)) return true
    if (
      /^(?:your|my|insert|replace|example|placeholder|dummy|fake|xxx+|test[_-]?key|api[_-]?key|secret[_-]?key|00000+)(?:$|[_-](?:here|key|token|secret)$)/i.test(
        afterPrefix,
      )
    ) {
      return true
    }
  }
  return false
}

function decodeBase64UrlJson(part: string): Record<string, unknown> | null {
  try {
    const padded = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    const decoded = new TextDecoder('utf-8').decode(bytes)
    const parsed: unknown = JSON.parse(decoded)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

const PROVIDER_PATTERNS: Array<{
  re: RegExp
  quick: string | RegExp
  kind: ParsedSecret['kind']
  label: string
  validate?: (v: string) => boolean
}> = [
  {
    re: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'sk-ant-',
    kind: 'api_key',
    label: 'Anthropic API key',
  },
  {
    re: /(?<![A-Za-z0-9_-])sk-(?:proj|svcacct|admin|live|test|or-v1)-[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'sk-',
    kind: 'api_key',
    label: 'OpenAI API key',
  },
  {
    re: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/g,
    quick: 'sk-',
    kind: 'api_key',
    label: 'OpenAI API key',
  },
  {
    re: /(?<![A-Za-z0-9_-])(?:sk|rk|ek|mk)_(?:live|test)_[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: /_[lt]/,
    kind: 'api_key',
    label: 'Stripe key',
  },
  {
    re: /(?<![A-Za-z0-9_-])whsec_[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'whsec_',
    kind: 'token',
    label: 'Stripe webhook secret',
  },
  {
    re: /(?<![A-Za-z0-9_-])csk-[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'csk-',
    kind: 'api_key',
    label: 'Cerebras API key',
  },
  {
    re: /(?<![A-Za-z0-9_-])gsk_[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'gsk_',
    kind: 'api_key',
    label: 'Groq API key',
  },
  {
    re: /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'github_pat_',
    kind: 'token',
    label: 'GitHub PAT',
  },
  {
    re: /(?<![A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'gh',
    kind: 'token',
    label: 'GitHub token',
  },
  {
    re: /(?<![A-Za-z0-9_-])gl(?:pat|rt|dt|oas|cbt)-[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'gl',
    kind: 'token',
    label: 'GitLab token',
  },
  {
    re: /(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{12,24}(?![A-Za-z0-9])/g,
    quick: /A(?:KIA|SIA|BIA|CCA)/,
    kind: 'api_key',
    label: 'AWS access key',
  },
  {
    re: /(?<![A-Za-z0-9_-])xox[bpoaser](?:\.xox[bpoas])?-[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
    quick: 'xox',
    kind: 'token',
    label: 'Slack token',
  },
  {
    re: /(?<![A-Za-z0-9_-])xapp-\d-[A-Z0-9]+-\d+-[a-zA-Z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
    quick: 'xapp-',
    kind: 'token',
    label: 'Slack app token',
  },
  {
    re: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9_-]{3,}\/[A-Za-z0-9_-]{3,}\/[A-Za-z0-9_-]{8,}/g,
    quick: 'hooks.slack.com',
    kind: 'token',
    label: 'Slack webhook',
  },
  {
    re: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d{15,22}\/[A-Za-z0-9_-]{20,}/g,
    quick: 'api/webhooks/',
    kind: 'token',
    label: 'Discord webhook',
  },
  {
    re: /(?<![A-Za-z0-9_.-])SG\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
    quick: 'SG.',
    kind: 'api_key',
    label: 'SendGrid API key',
  },
  {
    re: /(?:(?<=[^A-Za-z0-9_-])|(?<=^)|(?<=\b[bB][oO][tT]))\d{6,13}:[A-Za-z0-9_-]{14,}(?![A-Za-z0-9_-])/g,
    quick: ':',
    kind: 'token',
    label: 'Telegram bot token',
  },
  {
    re: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}(?![A-Za-z0-9_-])/g,
    quick: 'AIza',
    kind: 'api_key',
    label: 'Google API key',
  },
  {
    re: /(?<![A-Za-z0-9_-])ya29\.[0-9A-Za-z_-]{20,}(?![A-Za-z0-9_-])/g,
    quick: 'ya29.',
    kind: 'token',
    label: 'Google OAuth token',
  },
  {
    re: /(?<![A-Za-z0-9_-])hf_[A-Za-z0-9_-]{14,}(?![A-Za-z0-9_-])/g,
    quick: 'hf_',
    kind: 'token',
    label: 'HuggingFace token',
  },
  {
    re: /(?<![A-Za-z0-9_-])npm_[A-Za-z0-9_-]{14,}(?![A-Za-z0-9_-])/g,
    quick: 'npm_',
    kind: 'token',
    label: 'npm token',
  },
  {
    re: /(?<![A-Za-z0-9_-])pypi-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g,
    quick: 'pypi-',
    kind: 'token',
    label: 'PyPI token',
  },
  {
    re: /(?<![A-Za-z0-9_-])lin_api_[A-Za-z0-9_-]{14,}(?![A-Za-z0-9_-])/g,
    quick: 'lin_api_',
    kind: 'api_key',
    label: 'Linear API key',
  },
  {
    re: /(?<![A-Za-z0-9_-])(?:pplx-[A-Za-z0-9]{16,}|xai-[A-Za-z0-9]{16,}|sbp_[A-Za-z0-9]{20,}|re_[A-Za-z0-9_]{14,}|sntry[su]_[A-Za-z0-9_-]{16,}|do[por]_v1_[a-f0-9]{28,}|sh(?:pat|pca|ppa|pss)_[a-f0-9]{20,}|ntn_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9]{20,}|pscale_(?:tkn|pw)_[A-Za-z0-9_-]{16,}|napi_[A-Za-z0-9]{18,}|ph[xc]_[A-Za-z0-9]{18,}|tgp_v1_[A-Za-z0-9_-]{16,}|fw_[A-Za-z0-9]{16,}|sq0(?:atp|csp)-[A-Za-z0-9_-]{18,}|ATATT3xFfGF0[A-Za-z0-9_=-]{16,}|AGE-SECRET-KEY-1[A-Z0-9]{40,}|key-[0-9a-f]{32})(?![A-Za-z0-9_-])/g,
    quick: /(?:pplx-|xai-|sbp_|re_|sntry|do[por]_v1_|sh(?:pat|pca|ppa|pss)_|ntn_|secret_|pscale_|napi_|ph[xc]_|tgp_v1_|fw_|sq0|ATATT3|AGE-SECRET-KEY-|key-[0-9a-f])/,
    kind: 'api_key',
    label: 'API key',
  },
]

const NON_SECRET_KEY_NAME =
  /^(?:PUBLIC|PUBLISHABLE|SITE|CACHE|SORT|PRIMARY|FOREIGN|PARTITION|SHARD|BUCKET|OBJECT|MEMCACHE|TRANSLATION|I18N|LOCALE|MAP|HOT|SHORTCUT|REACT|ITEM|ROW|COLUMN|INDEX|IDEMPOTENCY|CORRELATION|TRACE|LOG|METRIC|FEATURE|CONFIG|GROUP|ROUTING|QUEUE|EXCHANGE|EVENT|STEP|NODE|SSH_PUBLIC|GPG_PUBLIC|PGP_PUBLIC)_KEY$/i

const NON_SECRET_STATUS_WORDS = new Set([
  'required',
  'optional',
  'invalid',
  'expired',
  'missing',
  'provided',
  'configured',
  'enabled',
  'disabled',
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'bearer',
  'basic',
  'oauth',
  'oauth2',
  'default',
  'internal',
  'external',
  'unknown',
  'empty',
  'public',
  'private',
  'active',
  'inactive',
  'pending',
  'revoked',
  'rotated',
  'verified',
])

const PEM_FULL_RE =
  /-{3,6}BEGIN (?:[A-Z0-9 -]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-{3,6}(?:\\r?\\n|[\s\S])*?-{3,6}END (?:[A-Z0-9 -]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-{3,6}/g
const PEM_PARTIAL_RE =
  /-{3,6}BEGIN (?:[A-Z0-9 -]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-{3,6}(?:\\r?\\n|\s)+(?:(?:Proc-Type:|DEK-Info:)[^\r\n\\]*(?:\\r?\\n|\s)+)*[A-Za-z0-9+/=.\s\\rn]{8,}/g
const JWT_RE =
  /(?<![A-Za-z0-9_-])(e[yw][A-Za-z0-9_+/=-]{4,})\.([A-Za-z0-9_+/=-]{6,})\.([A-Za-z0-9_+/=-]{3,}(?:\.[A-Za-z0-9_+/=-]{3,}){0,2})(?![A-Za-z0-9_-])/g
const AWS_SECRET_RE = /(?<![A-Za-z0-9/+_-])([A-Za-z0-9/+_-]{20,512}={0,2})(?![A-Za-z0-9/+_-])/g
// Any scheme with `user:password@host` (databases, brokers, socks5, rtsp, smb, mqtts, …). Allows a driver suffix
// (`postgresql+psycopg2://`), `@` and `/` in password, IPv6 `[::1]`, Cloud SQL `@/`; never crosses `://`
const DB_URL_RE =
  /\b([a-z][a-z0-9+.-]{1,24}):\/\/([^:\s/"'@]*):((?:(?!:\/\/)[^\s"'])+)@(\[[0-9a-fA-F:]+\]|[A-Za-z0-9._-]+|\/)(?::\d+)?/gi
const TOKEN_URL_RE = /\b(postgres(?:ql)?|mysql2?|mongodb(?:\+srv)?|rediss?|amqps?|https?):\/\/([A-Za-z0-9_.-]{10,})@([A-Za-z0-9._-]+(?::\d+)?)/gi
const QUERY_SECRET_RE =
  /(?<=[?&"'(\s;=])(api_?key|access_?token|auth_?token|refresh_?token|private_?token|api_?token|access_?key|secret_?key|auth_?key|client_?key|x-api-key|webhook_?secret|token|secret|client_secret|password|passwd|pwd)=([^&\s'"`<>)\];]+)/gi
const AUTH_HEADER_RE =
  /(?:^|[\s'"`({=,]|-H\s*['"]?)['"`]?(?:Proxy-)?Authorization['"`]?(?:\s*\]\s*=|\s*(?::|=>|,))\s*['"`]?(?:(?:Bearer|Token|Basic|ApiKey|Api-Key|Bot|SSWS|Key|HMAC|Splunk|SharedKey|OAuth|Digest|Negotiate|VAPID|AWS4-HMAC-SHA256)\s+)?(?:`([^`\r\n]+)`|([^\s'"`\\,;})]+))/gim
const API_HEADER_RE =
  /(?:^|[\s'"`({=,]|-H\s*['"]?)['"`]?([A-Za-z][A-Za-z0-9-]{0,36}(?:Api-?Key|Application-?Key|Auth-?Token|Access-?Token|Access-?Key|Secret-?Key|Webhook-?Secret|Private-?Token|Client-?Secret|Auth-?Key|Master-?Key|Subscription-?Key|Signing-?Key|Encryption-?Key|Service-?Key|Session-?Key|Api-?Token|Supabase-?Key|Secret|Token|-Key)|(?:Api-?Key|Auth-?Token|Access-?Token|Access-?Key|Secret-?Key|Private-?Token|Client-?Secret|Master-?Key|Api-?Token))['"`]?(?:\s*\]\s*=|\s*(?::|=>|,))\s*['"`]?(?:(?:Bearer|Token|Basic|Key)\s+)?(?:`([^`\r\n]+)`|([^\s'"`\\,;})]+))/gim
const BARE_BEARER_RE = /\b(?:Bearer|Basic)\s+([A-Za-z0-9_.+/=:-]{12,})/gi
const CURL_USER_RE = /(?:^|[\s])(?:-[sSLifkv]*[uU]|--(?:proxy-)?user)(?:\s+|=|(?=\S))(?:'([^']+)'|"([^"]+)"|([^\s\\]+))/g
const CURL_OAUTH_RE = /(?:^|[\s])--oauth2-bearer(?:\s+|=)(?:'([^']+)'|"([^"]+)"|([^\s\\]+))/g
const CLI_PASS_RE =
  /\b(?:redis-cli[^\r\n]*?(?:-a|--pass)(?:\s+|=)|mysql[^\r\n]*?(?:-p(?=\S)|--password(?:=|\s+))|docker\s+login[^\r\n]*?(?:-p|--password)(?:\s+|=)|wget[^\r\n]*?(?:--(?:http-|ftp-)?password)(?:\s+|=)|sshpass[^\r\n]*?-p(?:\s+|(?=\S)))(?:'([^']+)'|"([^"]+)"|([^\s\\]+))/gi
const ENV_LINE_RE =
  /^[ \t]*(?:(?:[#>*•][ \t]*|-[ \t]+|[+-](?=[A-Za-z_])))?(?:(?:export|const|let|var|set)[ \t]+)?['"`]?([A-Za-z_][A-Za-z0-9_.-]*)['"`]?[ \t]*(?::=|=>|[:=])[ \t]*(?:(?:Bearer|Token|Basic|ApiKey)[ \t]+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|([^\s\r\n"'`]+))/gm
const ENV_INLINE_RE =
  /(?:(?:-e|--env)[ \t]+|(?<=[\s:;=(,{[`]))['"`]?([A-Za-z_][A-Za-z0-9_.-]*)['"`]?[ \t]*(?::=|=>|=)[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|([^\s\r\n,;'")\]}`]+))/gm
const K8S_ENV_RE =
  /name\s*:\s*['"]?([A-Za-z_][A-Za-z0-9_.-]*)['"]?[ \t]*\r?\n[ \t]*value\s*:\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s#\r\n"']+))/gm
const LABEL_SECRET_RE =
  /(?:^|[\n,;\s*•-])(?:\*\*)?(secret\s+access\s+key|access\s+key\s+secret|api\s+key|secret\s+key|access\s+token|refresh\s+token|auth\s+token|bot\s+token|webhook\s+secret|signing\s+secret|client\s+secret|private\s+key|password|passwort|пароль|токен|секрет(?:ный\s+ключ)?)(?:\*\*)?\s*[:=]\s*(?:\*\*\s*)?(?:(?:Bearer|Token|Basic)\s+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|([^\s\r\n,;'"`)\]}*]+))/gim
const JSON_SECRET_RE = /['"]([A-Za-z_][A-Za-z0-9_.-]{2,48})['"]\s*(?::|=>|\]\s*=)\s*['"]([^'"\r\n]+)['"]/g
// A password said in a sentence rather than written as an assignment:
// "the admin password is Xy7!…", "пароль от админки: …", "wifi pass: …", "Passwort lautet …", "логин/пароль: admin / …".
const PROSE_PASSWORD_QUICK_RE = /pass|pwd|\bpw\b|парол|kennwort|contrase|\bclave\b/i
const PROSE_PASSWORD_RE =
  /(?<![\p{L}\p{N}_])(password|passwd|passphrase|passcode|pass|pwd|pw|passwort|kennwort|пароль|пароля|mot de passe|contraseña|clave)(?![\p{L}\p{N}_])((?:[ \t]+[\p{L}\p{N}][\p{L}\p{N}.'’/-]{0,24}){0,4}?)[ \t]*(?::|=|—|–|→|[-=]>|-(?=\s)|\b(?:is|was|has been|got|ist|wurde)\s+(?:now\s+|jetzt\s+)?(?:changed|reset|set|updated|rotated|switched|geändert)\s+(?:to|auf|zu)\b|\b(?:is|was|ist|lautet|est|es)\b|(?:теперь|сменили на|поменяли на|изменён на|изменен на)(?![\p{L}])|это)[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|«([^»\r\n]+)»|(\S+))/giu
// The same words with no separator at all: "пароль от вайфая Podval_2026", "login admin, password hunter2Hunter2"
const PROSE_PASSWORD_BARE_RE =
  /(?<![\p{L}\p{N}_])(?:password|passwd|passphrase|passcode|pwd|passwort|kennwort|пароль|пароля|mot de passe|contraseña)(?![\p{L}\p{N}_])([^\r\n]{0,80})/giu

/** A token that reads as a made-up password even with no separator before it: mixed case or an unusual symbol, with a digit. */
function isStrongBarePassword(val: string): boolean {
  if (val.length < 8 || val.length > 64) return false
  if (val.includes('://') || /@[\p{L}\p{N}-]+\.[\p{L}]{2,}/u.test(val)) return false
  const lower = /\p{Ll}/u.test(val)
  const upper = /\p{Lu}/u.test(val)
  const digit = /\d/.test(val)
  const oddSymbol = /[^\p{L}\p{N}\-._/:,]/u.test(val)
  if (!digit || !(lower || upper)) return false
  // hostnames, versions and ticket ids ("jenkins-prod-eu1", "v2.4.1", "JIRA-2291") are not passwords
  return (lower && upper) || oddSymbol
}

// A key or a token said in a sentence: "вот ключ от прода: 9fQ2…", "the api token for the sandbox is tk4L…"
const PROSE_KEY_QUICK_RE = /key|token|secret|ключ|токен|секрет|schl[üu]ssel/i
const PROSE_KEY_RE =
  /(?<![\p{L}\p{N}_])(key|token|secret|ключ|токен|секрет|schlüssel|schluessel)(?![\p{L}\p{N}_])((?:[ \t]+[\p{L}\p{N}][\p{L}\p{N}.'’/-]{0,24}){0,5}?)[ \t]*(?::|=|—|–|→|[-=]>|\b(?:is|ist)\b|это)[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|«([^»\r\n]+)»|(\S+))/giu

/** A made-up token: letters and digits, and either mixed case, an unusual symbol, or long with several digits. */
function looksLikeMadeUpToken(val: string): boolean {
  if (val.length < 10 || val.length > 128 || /\s/.test(val)) return false
  if (val.includes('://') || /@[\p{L}\p{N}-]+\.[\p{L}]{2,}/u.test(val)) return false
  const lower = /\p{Ll}/u.test(val)
  const upper = /\p{Lu}/u.test(val)
  const digits = (val.match(/\d/g) ?? []).length
  if (digits === 0 || !(lower || upper)) return false
  if (/^[\d\s.,:/x×%+-]+$/i.test(val)) return false
  const oddSymbol = /[^\p{L}\p{N}\-._/:,]/u.test(val)
  return (lower && upper) || oddSymbol || (val.length >= 16 && digits >= 3)
}

const PROSE_PASS_SHORT_LABEL_RE = /^(?:pass|pwd|pw|clave)$/i
// "boarding pass: AB12CD", "day pass - 25€": a pass that is not a password
const NOT_A_PASSWORD_PASS_RE =
  /(?:boarding|season|day|ski|bus|train|rail|press|backstage|hall|annual|monthly|weekly|park|parking|free|gym|lift|guest|visitor|tests?|checks?|builds?|ci)\s+$/i
const LOGIN_PAIR_BEFORE_RE = /(?:login|логин|user(?:name)?|имя|benutzer(?:name)?)\s*(?:[/\\|,&+]|и|and|und)\s*$/iu

function looksLikeProsePassword(val: string, shortLabel: boolean): boolean {
  if (val.length < (shortLabel ? 8 : 6) || val.length > 128) return false
  if (/^[\d\s.,:/x×%+-]+$/i.test(val)) return false // numbers, dates, times, sizes, scores
  if (/^\d+(?:[.,]\d+)?[\p{L}%€$₽]{1,4}$/u.test(val)) return false // 15min, 20%, 3.5h, 100€
  const lower = /\p{Ll}/u.test(val)
  const upper = /\p{Lu}/u.test(val)
  const digit = /\d/.test(val)
  const symbol = /[^\p{L}\p{N}]/u.test(val)
  if (Number(lower) + Number(upper) + Number(digit) + Number(symbol) < 2 || !(digit || symbol)) return false
  // An ordinary word with sentence punctuation ("Required.", "thanks!") or hyphenated words ("case-sensitive")
  if (!digit && /^\p{Lu}?\p{Ll}+[.!?…]*$/u.test(val)) return false
  if (!digit && !upper && /^\p{Ll}+(?:[-/'’]\p{Ll}+)+[.!?…]*$/u.test(val)) return false
  return true
}

const NETRC_PASS_RE = /\bmachine\s+\S+[^\r\n]*?\bpassword\s+([^\s\r\n]+)/gi
const FAST_SECRET_WORD_RE = /(?:key|token|secret|pass|pwd|auth|cred|pat|парол|токен|секрет)/i

function isSecretEnvKeyName(key: string): boolean {
  const up = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[.-]/g, '_')
    .toUpperCase()
  if (NON_SECRET_KEY_NAME.test(up)) return false
  if (/(?:AWS_ACCESS_KEY_ID|ACCESS_KEY_ID)$/.test(up)) return true
  if (
    /(?:_HEADER|_ENV|_VAR|_PATH|_FILE|_DIR|_NAME|_URL_PARAM|_PREFIX|_SUFFIX|_TYPE|_ALG|_ALGORITHM|_ID|_LENGTH|_SIZE|_TTL|_EXPIRY|_TIMEOUT|_ENABLED|_REQUIRED|_COUNT|_MODE|_FORMAT|_SCOPE|_URL|_URI|_HOST|_PORT|_USER|_USERNAME)$/i.test(
      up,
    )
  ) {
    return false
  }
  return /(?:SECRET|TOKEN|PASSWORD|PASSWD|PASSWORT|PASSPHRASE|PWD|_PASS(?:_|$)|^PASS$|_AUTH$|_PAT$|_CREDENTIAL|_CREDS$|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|SIGNING_?KEY|ENCRYPTION_?KEY|MASTER_?KEY|AUTH_?KEY|CLIENT_?KEY|APP_?KEY|SERVICE_?KEY|SESSION_?KEY|JWT_?KEY|^PSK$|_PSK$|PRE_?SHARED_?KEY|STRIPE_?KEY|OPENAI_?KEY|ANTHROPIC_?KEY|WEBHOOK_?KEY|BOT_?KEY|_KEY$|ПАРОЛЬ|ТОКЕН)/i.test(
    up,
  )
}

function secretKindForEnvName(key: string): { kind: ParsedSecret['kind']; label: string } {
  const up = key.replace(/[.-]/g, '_').toUpperCase()
  if (up.includes('AWS_SECRET') || up.includes('SECRET_ACCESS_KEY')) {
    return { kind: 'api_key', label: 'AWS secret key' }
  }
  if (up.includes('API_KEY') || up.includes('APIKEY') || up.includes('ACCESS_KEY')) {
    return { kind: 'api_key', label: key }
  }
  return { kind: 'token', label: key }
}

const DOMAIN_LIKE_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|app|ai|co|de|ru|uk|edu|gov|cloud|internal|local|lan)$/i
const FILE_PATH_LIKE_RE = /^(?:\/(?:usr|etc|var|opt|tmp|home|Users|app|src|bin|lib|mnt|srv|dev|proc|sys)\/|\.\.?\/|[A-Za-z]:\\)/

function isLikelySecretValue(val: string, key: string): boolean {
  if (!val) return false
  const isPassOrSecret = /(?:PASSWORD|PASSWD|PASSWORT|PWD|PASS|SECRET|ПАРОЛЬ)/i.test(key)
  const minLen = isPassOrSecret ? 5 : 8
  if (val.length < minLen) return false
  if (isPlaceholderSecret(val)) return false
  if (NON_SECRET_STATUS_WORDS.has(val.toLowerCase())) return false
  if (/^(?:https?:\/\/|mailto:)/i.test(val)) return false
  if (DOMAIN_LIKE_RE.test(val) || FILE_PATH_LIKE_RE.test(val)) return false
  // Pure lowercase English single word without digits/symbols is rarely a secret unless PASSWORD/SECRET with len >= 8
  if (/^[a-z]+$/.test(val) && val.length < (isPassOrSecret ? 8 : 14)) return false
  return true
}

export function collectSecretHits(text: string, now: Date): SecretHit[] {
  const hits: SecretHit[] = []

  const addIfFree = (hit: SecretHit): boolean => {
    if (hit.end <= hit.start) return false
    for (const existing of hits) {
      if (hit.start < existing.end && existing.start < hit.end) return false
    }
    hits.push(hit)
    return true
  }

  // 1. PEM private keys (full block or escaped single-line or truncated private key block)
  if (text.includes('---BEGIN')) {
    for (const m of text.matchAll(PEM_FULL_RE)) {
      addIfFree({
        start: m.index,
        end: m.index + m[0].length,
        value: m[0],
        kind: 'pem',
        label: 'PEM private key',
      })
    }
    for (const m of text.matchAll(PEM_PARTIAL_RE)) {
      const cleanVal = m[0].replace(/["']+$/, '')
      addIfFree({
        start: m.index,
        end: m.index + cleanVal.length,
        value: cleanVal,
        kind: 'pem',
        label: 'PEM private key',
      })
    }
  }

  // 2. JWTs & JWEs (valid decoded JSON header/payload, or unmistakable `eyJ...` 3-part token)
  if ((text.includes('ey') || text.includes('ew')) && text.includes('.')) {
    for (const m of text.matchAll(JWT_RE)) {
      const header = decodeBase64UrlJson(m[1])
      const payload = decodeBase64UrlJson(m[2])
      const hasValidHeader = Boolean(header && ('alg' in header || 'typ' in header || 'kid' in header || 'enc' in header))
      const looksUnmistakableJwt =
        m[1].startsWith('eyJ') && m[1].length >= 10 && m[2].length >= 8 && m[3].length >= 6
      if (!hasValidHeader && !looksUnmistakableJwt) continue
      const alg = header && typeof header.alg === 'string' ? header.alg : undefined
      const claimNames = payload ? Object.keys(payload) : []
      let expIso: string | null = null
      let expired: boolean | undefined
      if (payload && typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
        const expMs = payload.exp * 1000
        expIso = new Date(expMs).toISOString()
        expired = expMs < now.getTime()
      }
      addIfFree({
        start: m.index,
        end: m.index + m[0].length,
        value: m[0],
        kind: 'jwt',
        label: alg ? `JWT (${alg})` : 'JWT',
        alg,
        claimNames,
        expIso,
        expired,
      })
    }
  }

  // 3. Provider keys & webhooks (with fast pre-check!)
  let hasAwsAccessKey = false
  for (const { re, quick, kind, label, validate } of PROVIDER_PATTERNS) {
    if (typeof quick === 'string' ? !text.includes(quick) : !quick.test(text)) continue
    re.lastIndex = 0
    for (const m of text.matchAll(re)) {
      if (isPlaceholderSecret(m[0])) continue
      if (validate && !validate(m[0])) continue
      if (label === 'AWS access key') hasAwsAccessKey = true
      addIfFree({
        start: m.index,
        end: m.index + m[0].length,
        value: m[0],
        kind,
        label,
      })
    }
  }

  // 3b. Paired AWS Secret Access Key (20-64 char base64-like string when an AWS access key is present)
  if (hasAwsAccessKey) {
    for (const m of text.matchAll(AWS_SECRET_RE)) {
      const val = m[1]
      if (GIT_SHA_RE.test(val) || UUID_RE.test(val) || isPlaceholderSecret(val) || FILE_PATH_LIKE_RE.test(val) || DOMAIN_LIKE_RE.test(val)) {
        continue
      }
      const hasUpper = /[A-Z]/.test(val)
      const hasLower = /[a-z]/.test(val)
      const hasDigitOrSym = /[0-9/+=]/.test(val)
      if (!((hasUpper && hasLower) || (hasDigitOrSym && (hasUpper || hasLower)))) continue
      addIfFree({
        start: m.index,
        end: m.index + val.length,
        value: val,
        kind: 'api_key',
        label: 'AWS secret key',
      })
    }
  }

  // 4. Connection URLs with embedded credentials (redact full `user:pass` credential part!)
  if (text.includes('://')) {
    for (const m of text.matchAll(DB_URL_RE)) {
      const scheme = m[1]
      const user = m[2]
      const pass = m[3]
      if (pass.length < 3 || pass.includes('://') || isPlaceholderSecret(pass)) continue
      const credStart = m.index + scheme.length + 3
      const credVal = `${user}:${pass}`
      const fullAdded = addIfFree({
        start: credStart,
        end: credStart + credVal.length,
        value: credVal,
        kind: 'token',
        label: `${scheme.toLowerCase()} credentials`,
      })
      if (!fullAdded) {
        const passOffset = credStart + user.length + 1
        addIfFree({
          start: passOffset,
          end: passOffset + pass.length,
          value: pass,
          kind: 'token',
          label: `${scheme.toLowerCase()} password`,
        })
      }
    }

    // 4b. Token-only auth in URL (`redis://token@host:6379`, Sentry DSN `https://<key>@o123.ingest.sentry.io/...`)
    for (const m of text.matchAll(TOKEN_URL_RE)) {
      const scheme = m[1]
      const cred = m[2]
      if (isPlaceholderSecret(cred) || UUID_RE.test(cred)) continue
      // For https://user@host, require high-entropy token (not a plain username like `git@github.com`)
      if (/^https?$/i.test(scheme) && !(/[0-9]/.test(cred) && cred.length >= 16)) continue
      const credOffset = m.index + scheme.length + 3
      addIfFree({
        start: credOffset,
        end: credOffset + cred.length,
        value: cred,
        kind: 'token',
        label: `${scheme.toLowerCase()} credential`,
      })
    }
  }

  // 4c. Sensitive URL query / form-urlencoded parameters (`?api_key=...`, `-d "client_secret=..."`)
  if (text.includes('=')) {
    for (const m of text.matchAll(QUERY_SECRET_RE)) {
      const key = m[1]
      const val = m[2]
      if (!isLikelySecretValue(val, key)) continue
      const valStart = m.index + key.length + 1
      addIfFree({
        start: valStart,
        end: valStart + val.length,
        value: val,
        kind: /key/i.test(key) ? 'api_key' : 'token',
        label: key,
      })
    }
  }

  // 5. Authorization & API-key headers (plain, curl, Go Header.Set, Python dict, AND JSON/JS object notation)
  if (text.includes(':') || text.includes(',') || text.includes('=')) {
    if (/authorization/i.test(text)) {
      for (const m of text.matchAll(AUTH_HEADER_RE)) {
        const val = m[1] ?? m[2]
        if (!val || val.length < 6 || isPlaceholderSecret(val)) continue
        if (NON_SECRET_STATUS_WORDS.has(val.toLowerCase())) continue
        const valStart = m.index + m[0].lastIndexOf(val)
        addIfFree({
          start: valStart,
          end: valStart + val.length,
          value: val,
          kind: 'token',
          label: 'Authorization token',
        })
      }
    }

    if (/(?:key|token|secret)/i.test(text)) {
      for (const m of text.matchAll(API_HEADER_RE)) {
        const headerName = m[1]
        const val = m[2] ?? m[3]
        if (
          /^(?:x-request|x-trace|x-correlation|x-idempotency|x-cache|x-partition|x-public|content|cache|accept|user-agent|public|publishable)/i.test(
            headerName,
          )
        ) {
          continue
        }
        if (!val || val.length < 6 || isPlaceholderSecret(val)) continue
        if (NON_SECRET_STATUS_WORDS.has(val.toLowerCase())) continue
        if (/^[a-z]+$/.test(val) && val.length < 14) continue
        const valStart = m.index + m[0].lastIndexOf(val)
        addIfFree({
          start: valStart,
          end: valStart + val.length,
          value: val,
          kind: /key/i.test(headerName) ? 'api_key' : 'token',
          label: headerName,
        })
      }
    }
  }

  // 5b. Standalone `Bearer <token>` / `Basic <base64>`
  if (/\b(?:Bearer|Basic)\s+/i.test(text)) {
    for (const m of text.matchAll(BARE_BEARER_RE)) {
      const val = m[1]
      if (isPlaceholderSecret(val) || GIT_SHA_RE.test(val)) continue
      const isBasic = /^basic/i.test(m[0])
      if (isBasic) {
        if (!/^[A-Za-z0-9+/=]{12,}$/.test(val) || !/[A-Z]/.test(val) || !/[a-z]/.test(val)) continue
      } else if (!/[0-9]/.test(val) && !/[_-]/.test(val)) {
        continue
      }
      const valStart = m.index + m[0].lastIndexOf(val)
      addIfFree({
        start: valStart,
        end: valStart + val.length,
        value: val,
        kind: 'token',
        label: isBasic ? 'Basic auth token' : 'Bearer token',
      })
    }
  }

  // 6. curl -u / --user / -U / --proxy-user / --oauth2-bearer credentials
  if (
    /curl/i.test(text) &&
    (text.includes('-u') || text.includes('-U') || text.includes('--user') || text.includes('--proxy-user') || text.includes('--oauth2-bearer'))
  ) {
    for (const m of text.matchAll(CURL_USER_RE)) {
      const cred = m[1] ?? m[2] ?? m[3]
      if (!cred || cred.startsWith('-')) continue
      const credStart = m.index + m[0].lastIndexOf(cred)
      const colonIdx = cred.indexOf(':')
      if (colonIdx !== -1) {
        const userPart = cred.slice(0, colonIdx)
        const passPart = cred.slice(colonIdx + 1)
        if (passPart.length >= 3 && !isPlaceholderSecret(passPart)) {
          const fullAdded = addIfFree({
            start: credStart,
            end: credStart + cred.length,
            value: cred,
            kind: 'token',
            label: 'Basic auth credentials',
          })
          if (!fullAdded) {
            addIfFree({
              start: credStart + colonIdx + 1,
              end: credStart + cred.length,
              value: passPart,
              kind: 'token',
              label: 'Basic auth password',
            })
          }
        } else if (!passPart && userPart.length >= 6 && !isPlaceholderSecret(userPart)) {
          addIfFree({
            start: credStart,
            end: credStart + userPart.length,
            value: userPart,
            kind: 'api_key',
            label: 'Basic auth key',
          })
        }
      } else if (cred.length >= 8 && !isPlaceholderSecret(cred)) {
        addIfFree({
          start: credStart,
          end: credStart + cred.length,
          value: cred,
          kind: 'token',
          label: 'Basic auth credential',
        })
      }
    }
    if (text.includes('--oauth2-bearer')) {
      for (const m of text.matchAll(CURL_OAUTH_RE)) {
        const tok = m[1] ?? m[2] ?? m[3]
        if (!tok || tok.length < 6 || isPlaceholderSecret(tok)) continue
        const tokStart = m.index + m[0].lastIndexOf(tok)
        addIfFree({
          start: tokStart,
          end: tokStart + tok.length,
          value: tok,
          kind: 'token',
          label: 'OAuth2 bearer token',
        })
      }
    }
  }

  // 6b. CLI password flags (`redis-cli -a ...`, `mysql -p...`, `docker login -p ...`, `wget --password=`, `sshpass -p`)
  if (/(?:redis-cli|mysql|docker\s+login|wget|sshpass)/i.test(text)) {
    for (const m of text.matchAll(CLI_PASS_RE)) {
      const val = m[1] ?? m[2] ?? m[3]
      if (!val || val.startsWith('-') || val.length < 4 || isPlaceholderSecret(val)) continue
      const valStart = m.index + m[0].lastIndexOf(val)
      addIfFree({
        start: valStart,
        end: valStart + val.length,
        value: val,
        kind: 'token',
        label: 'CLI password',
      })
    }
  }

  // 7. .env / shell / INI / YAML / properties / Docker -e / K8s / .npmrc secret assignments (guarded by fast pre-check)
  if ((text.includes('=') || text.includes(':')) && FAST_SECRET_WORD_RE.test(text)) {
    if (text.includes('value:')) {
      for (const m of text.matchAll(K8S_ENV_RE)) {
        const key = m[1]
        const val = m[2] ?? m[3] ?? m[4]
        if (!val || !isSecretEnvKeyName(key) || !isLikelySecretValue(val, key)) continue
        const valStart = m.index + m[0].lastIndexOf(val)
        const meta = secretKindForEnvName(key)
        addIfFree({
          start: valStart,
          end: valStart + val.length,
          value: val,
          kind: meta.kind,
          label: meta.label,
        })
      }
    }

    for (const m of text.matchAll(ENV_LINE_RE)) {
      const key = m[1]
      const rawVal = m[2] ?? m[3] ?? m[4] ?? m[5]
      if (!rawVal) continue
      const val = rawVal.replace(/[,;]+$/, '')
      if (!isSecretEnvKeyName(key)) continue
      if (!isLikelySecretValue(val, key)) continue
      const valStart = m.index + m[0].lastIndexOf(val)
      const meta = secretKindForEnvName(key)
      addIfFree({
        start: valStart,
        end: valStart + val.length,
        value: val,
        kind: meta.kind,
        label: meta.label,
      })
    }

    if (text.includes('=')) {
      for (const m of text.matchAll(ENV_INLINE_RE)) {
        const key = m[1]
        const val = m[2] ?? m[3] ?? m[4] ?? m[5]
        if (!val) continue
        if (!isSecretEnvKeyName(key)) continue
        if (!isLikelySecretValue(val, key)) continue
        const valStart = m.index + m[0].lastIndexOf(val)
        const meta = secretKindForEnvName(key)
        addIfFree({
          start: valStart,
          end: valStart + val.length,
          value: val,
          kind: meta.kind,
          label: meta.label,
        })
      }
    }

    // 7b. Multi-word / localized secret labels (`Secret Access Key: ...`, `Passwort: ...`, `Пароль: ...`)
    for (const m of text.matchAll(LABEL_SECRET_RE)) {
      const labelName = m[1].trim()
      const val = m[2] ?? m[3] ?? m[4] ?? m[5]
      if (!val) continue
      if (!isLikelySecretValue(val, labelName)) continue
      const valStart = m.index + m[0].lastIndexOf(val)
      const meta = secretKindForEnvName(labelName.replace(/\s+/g, '_'))
      addIfFree({
        start: valStart,
        end: valStart + val.length,
        value: val,
        kind: meta.kind,
        label: labelName,
      })
    }

    // 8. JSON / JS / Python / PHP dict secret fields (`"any_secret_key": "..."`, `'api_key': '...'`)
    if (text.includes('"') || text.includes("'")) {
      for (const m of text.matchAll(JSON_SECRET_RE)) {
        const key = m[1]
        const val = m[2]
        if (!isSecretEnvKeyName(key)) continue
        if (!isLikelySecretValue(val, key)) continue
        const valStart = m.index + m[0].lastIndexOf(val)
        const meta = secretKindForEnvName(key)
        addIfFree({
          start: valStart,
          end: valStart + val.length,
          value: val,
          kind: meta.kind,
          label: meta.label,
        })
      }
    }
  }

  // 7c. A password said in a sentence ("the admin password is …", "пароль от админки: …", "wifi pass: …")
  if (PROSE_PASSWORD_QUICK_RE.test(text)) {
    const labelsWithSeparator = new Set<number>()
    for (const m of text.matchAll(PROSE_PASSWORD_RE)) {
      labelsWithSeparator.add(m.index)
      const labelName = m[1]
      const shortLabel = PROSE_PASS_SHORT_LABEL_RE.test(labelName)
      const before = text.slice(Math.max(0, m.index - 28), m.index)
      if (/^pass$/i.test(labelName) && NOT_A_PASSWORD_PASS_RE.test(before)) continue
      const quoted = m[3] ?? m[4] ?? m[5] ?? m[6]
      let val = quoted ?? m[7] ?? ''
      let valStart = m.index + m[0].lastIndexOf(val)
      if (quoted === undefined) {
        // "login/password: admin / Xy7…" or "admin:Xy7…": the password is the second of the pair
        if (LOGIN_PAIR_BEFORE_RE.test(before)) {
          const lineEnd = text.indexOf('\n', valStart)
          const rest = text.slice(valStart, lineEnd < 0 ? text.length : lineEnd)
          const pair = rest.match(/^(\S+?)(\s*[/\\|,]\s*|\s+|:)(\S+)/)
          if (pair) {
            valStart += pair[1].length + pair[2].length
            val = pair[3]
          }
        }
        // sentence punctuation after the value is not part of it
        val = val.replace(/[.,;:]+$/, '')
        if (!val.includes('(')) val = val.replace(/\)+$/, '')
      }
      if (!val || !looksLikeProsePassword(val, shortLabel) || !isLikelySecretValue(val, 'password')) continue
      addIfFree({
        start: valStart,
        end: valStart + val.length,
        value: val,
        kind: 'token',
        label: 'password',
      })
    }
    // No separator after the word: the first made-up-looking token on the same line, a few words on at most.
    for (const m of text.matchAll(PROSE_PASSWORD_BARE_RE)) {
      if (labelsWithSeparator.has(m.index)) continue
      const tail = m[1]
      const tailStart = m.index + m[0].length - tail.length
      let seen = 0
      for (const t of tail.matchAll(/\S+/g)) {
        seen += 1
        if (seen > 6) break
        const lead = t[0].match(/^["'`«(]+/)?.[0].length ?? 0
        const val = t[0].slice(lead).replace(/["'`»)]+$/, '').replace(/[.,;:]+$/, '')
        if (!isStrongBarePassword(val) || !isLikelySecretValue(val, 'password')) continue
        const valStart = tailStart + t.index + lead
        addIfFree({ start: valStart, end: valStart + val.length, value: val, kind: 'token', label: 'password' })
        break
      }
    }
  }

  // 7d. A key or a token said in a sentence, with a made-up-looking value after it
  if (PROSE_KEY_QUICK_RE.test(text)) {
    for (const m of text.matchAll(PROSE_KEY_RE)) {
      const quoted = m[3] ?? m[4] ?? m[5] ?? m[6]
      let val = quoted ?? m[7] ?? ''
      if (quoted === undefined) {
        val = val.replace(/[.,;:]+$/, '')
        if (!val.includes('(')) val = val.replace(/\)+$/, '')
      }
      if (!val || !looksLikeMadeUpToken(val) || !isLikelySecretValue(val, 'token')) continue
      const valStart = m.index + m[0].lastIndexOf(val)
      addIfFree({ start: valStart, end: valStart + val.length, value: val, kind: 'token', label: m[1].toLowerCase() })
    }
  }

  // 9. `.netrc` credentials (`machine ... login ... password <secret>`)
  if (/machine\s+/i.test(text) && /password\s+/i.test(text)) {
    for (const m of text.matchAll(NETRC_PASS_RE)) {
      const val = m[1]
      if (!isLikelySecretValue(val, 'password')) continue
      const valStart = m.index + m[0].lastIndexOf(val)
      addIfFree({
        start: valStart,
        end: valStart + val.length,
        value: val,
        kind: 'token',
        label: 'netrc password',
      })
    }
  }

  // 10. Vendor token formats from the gitleaks rule set. The rules above know more about each value they find
  // (its label, its pair, its place in a URL), so on overlap they win.
  for (const h of gitleaksHits(text)) {
    if (isPlaceholderSecret(h.value)) continue
    addIfFree({
      start: h.start,
      end: h.end,
      value: h.value,
      kind: h.id === 'private-key' ? 'pem' : /key/.test(h.id) ? 'api_key' : 'token',
      label: h.id.replace(/-/g, ' '),
    })
  }

  // 11. Credential context: a line that talks about a password, a key, a token, a cookie or a recovery code, and a
  // made-up-looking string on it or alone on the next line. Runs last: everything above is more specific.
  for (const h of credentialContextHits(text, hits.slice(), isPlaceholderSecret)) {
    addIfFree({ start: h.start, end: h.end, value: h.value, kind: 'token', label: h.label })
  }

  hits.sort((a, b) => a.start - b.start)
  return hits
}

/** What stands in for a random-looking string in the copy of the text that is sent to a model. */
export const MODEL_MASK = '⟦masked⟧'
const RANDOM_TOKEN_RE = /[A-Za-z0-9_\-+/]{24,}={0,2}/g

function looksRandom(tok: string): boolean {
  let digits = 0
  let letters = 0
  let run = 0
  let longestLowerRun = 0
  for (let i = 0; i < tok.length; i += 1) {
    const c = tok.charCodeAt(i)
    const lower = c >= 97 && c <= 122
    if (c >= 48 && c <= 57) digits += 1
    else if (lower || (c >= 65 && c <= 90)) letters += 1
    run = lower ? run + 1 : 0
    if (run > longestLowerRun) longestLowerRun = run
  }
  // words, identifiers and paths have long lower-case runs and few digits; made-up tokens do not
  if (digits < 2 || letters < 4 || longestLowerRun >= 7) return false
  return shannonEntropy(tok) >= 3.7
}

/**
 * The last net before text leaves the browser for a model. The rules above seal what they recognise; this hides
 * every long random-looking string they did not, whatever it is: an unknown key format, a hash, an id.
 * It is applied only to the copy a model reads. On screen the text stays as pasted. A model that sees
 * `⟦masked⟧` in place of a commit hash loses nothing; a key that leaves cannot be taken back.
 * A statement of a model's answer that contains `⟦masked⟧` must not replace a seed statement.
 */
export function maskForModel(text: string): string {
  if (text.length < 10) return text
  // Shorter strings first: too choppy to be words, or letters that make no common pairs. A generated password is 12 to 20 long.
  const short = text.replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{10,23}(?![A-Za-z0-9])/g, (tok) => (looksMachineMadeLoose(tok) ? MODEL_MASK : tok))
  return short.replace(RANDOM_TOKEN_RE, (tok, offset: number) => {
    if (!tok.includes('/')) return looksRandom(tok) ? MODEL_MASK : tok
    // With slashes it is either base64 or a path. A path follows a dot, a colon or a slash (`github.` + `com/org/repo`)
    // or is made of lower-case words; its segments are judged one by one, so a link survives and a random segment
    // in it does not. Anything else is judged whole.
    const before = offset > 0 ? short[offset - 1] : ''
    const pathLike = before === '.' || before === ':' || before === '/' || tok.startsWith('/') || !/[A-Z]/.test(tok)
    if (!pathLike) return looksRandom(tok) ? MODEL_MASK : tok
    return tok
      .split('/')
      .map((seg) => (seg.length >= 20 && looksRandom(seg) ? MODEL_MASK : seg))
      .join('/')
  })
}

/** The text of a paste for a model: strings that stand next to a credential word are hidden, then the last net. */
export function maskPasteForModel(text: string): string {
  return maskCredentialLines(text, MODEL_MASK, isPlaceholderSecret)
}

/** The same for a seed program: only inside its string literals. */
export function maskProgramForModel(program: string): string {
  return maskCredentialLiterals(program, MODEL_MASK, isPlaceholderSecret)
}
