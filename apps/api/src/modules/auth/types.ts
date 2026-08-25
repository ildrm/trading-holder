export type AuthContext = {
  organizationId: string
  userId: string
  sessionId: string
  email: string
  displayName: string
  locale: string
  csrfTokenHash: string
  capabilities: Set<string>
  portfolioScope: string[]
}

