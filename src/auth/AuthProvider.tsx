import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { apiRequest, setCsrfToken } from '../api/client'

export type AuthUser = {
  id: string
  email: string
  displayName: string
  locale: string
}

type AuthSession = {
  user: AuthUser
  organizationId: string
  capabilities: string[]
  portfolioScope: string[]
  csrfToken: string
  expiresAt?: string
}

type LoginInput = {
  organizationSlug: string
  email: string
  password: string
  mfaCode?: string
}

type AuthContextValue = {
  user: AuthUser | null
  organizationId: string | null
  capabilities: Set<string>
  loading: boolean
  unavailable: boolean
  login: (input: LoginInput) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null)
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)

  const restoreSession = useCallback(async () => {
    try {
      const restored = await apiRequest<AuthSession>('/api/v1/auth/me')
      setCsrfToken(restored.csrfToken)
      setSession(restored)
      setUnavailable(false)
    } catch (error) {
      setCsrfToken(null)
      setSession(null)
      setUnavailable(!(error instanceof Error && 'status' in error && error.status === 401))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void restoreSession()
    const onUnauthorized = () => {
      setCsrfToken(null)
      setSession(null)
    }
    window.addEventListener('madar:unauthorized', onUnauthorized)
    return () => window.removeEventListener('madar:unauthorized', onUnauthorized)
  }, [restoreSession])

  const login = useCallback(async (input: LoginInput) => {
    const authenticated = await apiRequest<AuthSession>('/api/v1/auth/login', { method: 'POST', body: JSON.stringify(input) })
    setCsrfToken(authenticated.csrfToken)
    setSession(authenticated)
    setUnavailable(false)
  }, [])

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/v1/auth/logout', { method: 'POST' })
    } finally {
      setCsrfToken(null)
      setSession(null)
    }
  }, [])

  const value = useMemo<AuthContextValue>(() => ({
    user: session?.user ?? null,
    organizationId: session?.organizationId ?? null,
    capabilities: new Set(session?.capabilities ?? []),
    loading,
    unavailable,
    login,
    logout,
  }), [session, loading, unavailable, login, logout])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within AuthProvider')
  return context
}

