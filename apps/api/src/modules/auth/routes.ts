import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { parseBody, sendData } from '../../shared/http.js'
import { AuthService } from './service.js'

const loginSchema = z.object({
  organizationSlug: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(320),
  password: z.string().min(12).max(1_024),
  mfaCode: z.string().regex(/^\d{6}$/).optional(),
})

export async function registerAuthRoutes(app: FastifyInstance, authService: AuthService): Promise<void> {
  app.post('/api/v1/auth/login', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    handler: async (request, reply) => {
      const data = await authService.login(parseBody(loginSchema, request), request, reply)
      return sendData(reply, request, data)
    },
  })

  app.get('/api/v1/auth/me', { preHandler: [authService.authenticate] }, async (request, reply) => {
    const auth = request.auth!
    const csrfToken = await authService.rotateCsrf(request)
    return sendData(reply, request, {
      user: {
        id: auth.userId,
        email: auth.email,
        displayName: auth.displayName,
        locale: auth.locale,
      },
      organizationId: auth.organizationId,
      capabilities: [...auth.capabilities].sort(),
      portfolioScope: auth.portfolioScope,
      csrfToken,
    })
  })

  app.post('/api/v1/auth/mfa/setup', { preHandler: [authService.authenticate] }, async (request, reply) => {
    return sendData(reply, request, await authService.beginMfaEnrollment(request))
  })

  app.post('/api/v1/auth/mfa/enable', { preHandler: [authService.authenticate] }, async (request, reply) => {
    const body = parseBody(z.object({ code: z.string().regex(/^\d{6}$/) }), request)
    await authService.enableMfa(request, body.code)
    return sendData(reply, request, { enabled: true })
  })

  app.post('/api/v1/auth/password', { preHandler: [authService.authenticate] }, async (request, reply) => {
    const body = parseBody(z.object({
      currentPassword: z.string().min(12).max(1_024),
      newPassword: z.string().min(14).max(1_024).regex(/[a-z]/).regex(/[A-Z]/).regex(/\d/),
    }), request)
    await authService.changePassword(request, body.currentPassword, body.newPassword)
    return sendData(reply, request, { changed: true })
  })

  app.post('/api/v1/auth/logout', { preHandler: [authService.authenticate] }, async (request, reply) => {
    await authService.logout(request, reply)
    return sendData(reply, request, { loggedOut: true })
  })
}
