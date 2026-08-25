import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Direction, Locale } from '../domain/types'
import { localeDirections, localeNames, translate, type MessageKey } from './messages'

interface I18nContextValue {
  locale: Locale
  direction: Direction
  localeNames: Record<Locale, string>
  setLocale: (locale: Locale) => void
  t: (key: MessageKey) => string
}

const I18nContext = createContext<I18nContextValue | null>(null)

const supportedLocales: Locale[] = ['en', 'fa', 'ar', 'tr', 'ru', 'zh-CN', 'fr', 'de', 'es', 'it']

function getInitialLocale(): Locale {
  const saved = window.localStorage.getItem('madar.locale') as Locale | null
  return saved && supportedLocales.includes(saved) ? saved : 'fa'
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(getInitialLocale)
  const direction = localeDirections[locale]

  useEffect(() => {
    document.documentElement.lang = locale
    document.documentElement.dir = direction
    window.localStorage.setItem('madar.locale', locale)
  }, [direction, locale])

  const value = useMemo<I18nContextValue>(
    () => ({ locale, direction, localeNames, setLocale, t: (key) => translate(locale, key) }),
    [direction, locale],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  const value = useContext(I18nContext)
  if (!value) throw new Error('useI18n must be used within I18nProvider')
  return value
}
