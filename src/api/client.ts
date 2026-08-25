export type ApiEnvelope<T> = {
  data: T
  meta: {
    requestId: string
    timestamp: string
  }
}

export type ApiFailure = {
  error: {
    code: string
    message: string
    details: Array<{ field?: string; message: string }>
  }
  meta?: {
    requestId: string
    timestamp: string
  }
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: ApiFailure['error']['details']
  readonly requestId?: string

  constructor(status: number, failure: ApiFailure) {
    super(failure.error.message)
    this.name = 'ApiError'
    this.status = status
    this.code = failure.error.code
    this.details = failure.error.details
    this.requestId = failure.meta?.requestId
  }
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? ''
const CSRF_STORAGE_KEY = 'madar.csrf'

export function setCsrfToken(token: string | null): void {
  if (token) window.sessionStorage.setItem(CSRF_STORAGE_KEY, token)
  else window.sessionStorage.removeItem(CSRF_STORAGE_KEY)
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  const method = (init.method ?? 'GET').toUpperCase()
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrfToken = window.sessionStorage.getItem(CSRF_STORAGE_KEY)
    if (csrfToken) headers.set('X-CSRF-Token', csrfToken)
    if (!headers.has('Idempotency-Key')) headers.set('Idempotency-Key', crypto.randomUUID())
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    method,
    headers,
    credentials: 'include',
  })
  const contentType = response.headers.get('content-type') ?? ''
  const payload = contentType.includes('application/json') ? await response.json() as ApiEnvelope<T> | ApiFailure : null
  if (!response.ok) {
    const failure = payload && 'error' in payload
      ? payload
      : { error: { code: 'HTTP_ERROR', message: `Request failed with status ${response.status}`, details: [] } }
    if (response.status === 401) window.dispatchEvent(new CustomEvent('madar:unauthorized'))
    throw new ApiError(response.status, failure)
  }
  if (!payload || !('data' in payload)) throw new Error('The API returned an invalid response')
  return payload.data
}

