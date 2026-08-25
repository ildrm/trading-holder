import type { Locale } from '../domain/types'

const intlLocales: Record<Locale, string> = {
  en: 'en-US',
  fa: 'fa-IR',
  ar: 'ar-SA',
  tr: 'tr-TR',
  ru: 'ru-RU',
  'zh-CN': 'zh-CN',
  fr: 'fr-FR',
  de: 'de-DE',
  es: 'es-ES',
  it: 'it-IT',
}

export function formatMoney(value: string, currency: string, locale: Locale, showPlus = false): string {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return value
  const formatted = new Intl.NumberFormat(intlLocales[locale], {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: showPlus ? 'always' : 'auto',
  }).format(numeric)
  return formatted
}

export function formatDecimal(value: string, locale: Locale, maximumFractionDigits = 4): string {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return value
  return new Intl.NumberFormat(intlLocales[locale], {
    minimumFractionDigits: 0,
    maximumFractionDigits,
  }).format(numeric)
}

export function formatPercent(value: string, locale: Locale, showPlus = false): string {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return value
  return new Intl.NumberFormat(intlLocales[locale], {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
    signDisplay: showPlus ? 'always' : 'auto',
  }).format(numeric / 100)
}

export function formatDateTime(value: string, locale: Locale): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(intlLocales[locale], {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(date)
}
