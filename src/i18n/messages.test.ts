import { describe, expect, it } from 'vitest'
import type { Locale } from '../domain/types'
import { localeDirections, localeNames, messages } from './messages'

const locales: Locale[] = ['en', 'fa', 'ar', 'tr', 'ru', 'zh-CN', 'fr', 'de', 'es', 'it']

describe('localization catalog', () => {
  it('provides a non-empty value for every message in all ten locales', () => {
    for (const translations of Object.values(messages)) {
      for (const locale of locales) {
        expect(translations[locale].trim(), `${locale} translation should exist`).not.toBe('')
      }
    }
  })

  it('defines native names and architectural directions', () => {
    expect(Object.keys(localeNames)).toHaveLength(10)
    expect(localeDirections.fa).toBe('rtl')
    expect(localeDirections.ar).toBe('rtl')
    expect(localeDirections.en).toBe('ltr')
    expect(localeDirections['zh-CN']).toBe('ltr')
  })
})
