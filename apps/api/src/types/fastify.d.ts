import type { AuthContext } from '../modules/auth/types.js'

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null
  }
}

export {}

