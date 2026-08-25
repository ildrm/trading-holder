import { useState, type FormEvent } from 'react'
import { AlertTriangle, KeyRound, Languages, LoaderCircle, LockKeyhole, ShieldCheck } from 'lucide-react'
import type { Locale } from '../../domain/types'
import { ApiError } from '../../api/client'
import { useAuth } from '../../auth/AuthProvider'
import { useI18n } from '../../i18n/I18nProvider'

export function LoginPage() {
  const { login, unavailable } = useAuth()
  const { locale, localeNames, setLocale, t } = useI18n()
  const [organizationSlug, setOrganizationSlug] = useState('madar-dev')
  const [email, setEmail] = useState('reviewer@example.test')
  const [password, setPassword] = useState('')
  const [mfaCode, setMfaCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mfaRequired, setMfaRequired] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      await login({ organizationSlug, email, password, ...(mfaCode ? { mfaCode } : {}) })
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'MFA_REQUIRED') setMfaRequired(true)
      setError(reason instanceof Error ? reason.message : t('auth.genericError'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="login-page">
      <section className="login-brand" aria-label={t('app.name')}>
        <div className="login-brand__mark" aria-hidden="true">◉</div>
        <p>{t('auth.platform')}</p>
        <h1>{t('auth.headline')}</h1>
        <p>{t('auth.assurance')}</p>
        <ul>
          <li><ShieldCheck size={18} />{t('auth.control')}</li>
          <li><LockKeyhole size={18} />{t('auth.audit')}</li>
        </ul>
      </section>
      <section className="login-panel">
        <div className="login-panel__toolbar">
          <Languages size={17} />
          <select aria-label={t('auth.language')} value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
            {(Object.keys(localeNames) as Locale[]).map((item) => <option key={item} value={item}>{localeNames[item]}</option>)}
          </select>
        </div>
        <form className="login-form" onSubmit={submit}>
          <header>
            <span className="login-form__icon"><KeyRound size={22} /></span>
            <h2>{t('auth.signIn')}</h2>
            <p>{t('auth.signInHint')}</p>
          </header>
          {unavailable && <div className="login-message login-message--warning"><AlertTriangle size={17} />{t('auth.serviceUnavailable')}</div>}
          {error && <div className="login-message login-message--error" role="alert"><AlertTriangle size={17} />{error}</div>}
          <label>
            <span>{t('auth.organization')}</span>
            <input name="organization" value={organizationSlug} onChange={(event) => setOrganizationSlug(event.target.value)} autoComplete="organization" required />
          </label>
          <label>
            <span>{t('auth.email')}</span>
            <input name="email" type="email" dir="ltr" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" required />
          </label>
          <label>
            <span>{t('auth.password')}</span>
            <input name="password" type="password" dir="ltr" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" minLength={12} required autoFocus />
          </label>
          {mfaRequired && <label>
            <span>{t('auth.mfaCode')}</span>
            <input name="mfaCode" inputMode="numeric" dir="ltr" value={mfaCode} onChange={(event) => setMfaCode(event.target.value.replace(/\D/g, '').slice(0, 6))} pattern="\d{6}" autoComplete="one-time-code" required />
          </label>}
          <button className="button button--primary login-form__submit" type="submit" disabled={submitting}>
            {submitting ? <LoaderCircle className="is-spinning" size={18} /> : <LockKeyhole size={18} />}
            {submitting ? t('auth.signingIn') : t('auth.signIn')}
          </button>
        </form>
      </section>
    </main>
  )
}

