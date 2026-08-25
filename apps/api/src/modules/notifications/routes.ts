import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { AppError } from '../../shared/errors.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import { recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'

const uuid = z.string().uuid()

export async function registerNotificationRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/notifications', { preHandler: [auth.authenticate, auth.requireCapability('notification.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ unread: z.coerce.boolean().default(false), limit: z.coerce.number().int().min(1).max(200).default(50) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const rows = await client.query(
        `SELECT id, severity, event_type AS "eventType", title, message,
                object_type AS "objectType", object_id AS "objectId",
                correlation_id AS "correlationId", occurred_at AS "occurredAt", read_at AS "readAt"
         FROM notifications
         WHERE ($1::boolean = false OR read_at IS NULL)
         ORDER BY occurred_at DESC LIMIT $2`,
        [query.unread, query.limit],
      )
      const count = await client.query<{ unread_count: number }>(
        'SELECT count(*)::integer AS unread_count FROM notifications WHERE read_at IS NULL',
      )
      return { items: rows.rows, unreadCount: count.rows[0]!.unread_count }
    })
    return sendData(reply, request, result)
  })

  app.post('/api/v1/notifications/:id/read', { preHandler: [auth.authenticate, auth.requireCapability('notification.read')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    parseBody(z.object({ read: z.literal(true).default(true) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const updated = await client.query<{ read_at: Date | null }>(
        'UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING read_at',
        [id, context.userId],
      )
      if (!updated.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Notification was not found')
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'notification.read', objectType: 'notification', objectId: id, source: 'api', correlationId: randomUUID() })
      return { id, readAt: updated.rows[0].read_at }
    })
    return sendData(reply, request, result)
  })
}
