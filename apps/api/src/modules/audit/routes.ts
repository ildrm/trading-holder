import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { parseQuery, sendData } from '../../shared/http.js'
import type { AuthService } from '../auth/service.js'

export async function registerAuditRoutes(app: FastifyInstance, database: Database, auth: AuthService): Promise<void> {
  app.get('/api/v1/audit-events', { preHandler: [auth.authenticate, auth.requireCapability('audit.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({
      objectType: z.string().max(80).optional(),
      objectId: z.string().max(200).optional(),
      actorId: z.string().uuid().optional(),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query(
      `SELECT ae.id, ae.action, ae.object_type AS "objectType", ae.object_id AS "objectId",
              ae.object_version AS "objectVersion", ae.reason, ae.source,
              ae.correlation_id AS "correlationId", ae.before_state AS "beforeState",
              ae.after_state AS "afterState", ae.occurred_at AS "occurredAt",
              u.display_name AS "actorName", u.email AS "actorEmail"
       FROM audit_events ae LEFT JOIN users u ON u.id = ae.actor_id
       WHERE ($1::text IS NULL OR ae.object_type = $1)
         AND ($2::text IS NULL OR ae.object_id = $2)
         AND ($3::uuid IS NULL OR ae.actor_id = $3)
         AND ($4::timestamptz IS NULL OR ae.occurred_at >= $4)
         AND ($5::timestamptz IS NULL OR ae.occurred_at <= $5)
       ORDER BY ae.occurred_at DESC, ae.id DESC LIMIT $6`,
      [query.objectType ?? null, query.objectId ?? null, query.actorId ?? null, query.from ?? null, query.to ?? null, query.limit],
    )).rows)
    return sendData(reply, request, rows)
  })
}

