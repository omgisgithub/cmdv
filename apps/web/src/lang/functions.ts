import { defineFunction } from '@openuidev/react-lang'
import { z } from 'zod/v4'

export const HmFn = defineFunction({
  name: 'Hm',
  description: 'Format decimal hours as human hours/minutes (e.g. 0.75 -> "45m", 3.25 -> "3h 15m")',
  params: z.object({
    hours: z.number(),
  }),
  returns: z.string(),
  fn: ({ hours }) => {
    if (!Number.isFinite(hours)) return '0m'
    const neg = hours < 0
    const mins = Math.round(Math.abs(hours) * 60)
    const h = Math.floor(mins / 60)
    const m = mins % 60
    const core = h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`
    return neg ? `-${core}` : core
  },
})

export const Round2Fn = defineFunction({
  name: 'Round2',
  description: 'Round a number to at most 2 decimal places',
  params: z.object({
    value: z.number(),
  }),
  returns: z.number(),
  fn: ({ value }) => {
    if (!Number.isFinite(value)) return 0
    return Math.round(value * 100) / 100
  },
})

export const PctFn = defineFunction({
  name: 'Pct',
  description: 'Compute percentage (0..100+) of part / total',
  params: z.object({
    part: z.number(),
    total: z.number(),
  }),
  returns: z.number(),
  fn: ({ part, total }) => {
    if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0
    return Math.round((part / total) * 100)
  },
})

export const MoneyFn = defineFunction({
  name: 'Money',
  description: 'Format an amount with its currency sign and two decimals, e.g. Money(1234.5, "€") -> "€1,234.50"',
  params: z.object({
    value: z.number(),
    unit: z.string().optional(),
  }),
  returns: z.string(),
  fn: ({ value, unit }) => {
    const n = Number.isFinite(value) ? value : 0
    const text = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(n))
    return `${n < 0 ? '-' : ''}${unit ?? ''}${text}`
  },
})

export const customFunctions = [HmFn, Round2Fn, PctFn, MoneyFn]
