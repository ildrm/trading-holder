import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database } from '../../database/client.js'
import { encryptSecret } from '../../shared/crypto.js'
import { AppError } from '../../shared/errors.js'
import { parseBody, parseParams, parseQuery, sendData } from '../../shared/http.js'
import { addOutboxEvent, recordAudit } from '../audit/service.js'
import type { AuthService } from '../auth/service.js'
import { executeIdempotent } from '../idempotency/service.js'

const uuid = z.string().uuid()
const decimalString = z.string().regex(/^\d+(?:\.\d+)?$/)

function idempotencyKey(request: FastifyRequest): string {
  const value = request.headers['idempotency-key']
  if (typeof value !== 'string') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required')
  return value
}

export async function registerCatalogRoutes(app: FastifyInstance, database: Database, auth: AuthService, encryptionKey: string): Promise<void> {
  app.get('/api/v1/portfolios', { preHandler: [auth.authenticate, auth.requireCapability('portfolio.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ status: z.enum(['draft', 'active', 'closing', 'closed']).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => {
      const result = await client.query(
        `SELECT p.id, p.code, p.name, p.strategy, p.accounting_model AS "accountingModel",
                p.base_currency AS "baseCurrency", p.status, p.nav_frequency AS "navFrequency",
                p.cutoff_time AS "cutoffTime", p.version, p.created_at AS "createdAt",
                ns.nav, ns.nav_per_unit AS "navPerUnit", ns.nav_date AS "navDate"
         FROM portfolios p
         LEFT JOIN LATERAL (
           SELECT nav, nav_per_unit, nav_date FROM nav_snapshots
           WHERE portfolio_id = p.id AND is_final = true ORDER BY nav_date DESC LIMIT 1
         ) ns ON true
         WHERE ($1::text IS NULL OR p.status = $1)
         ORDER BY p.name LIMIT $2`,
        [query.status ?? null, query.limit],
      )
      return result.rows
    })
    return sendData(reply, request, rows)
  })

  app.get('/api/v1/portfolios/:id', { preHandler: [auth.authenticate, auth.requireCapability('portfolio.read')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const context = request.auth!
    const detail = await database.withAccess(context, async (client) => {
      const portfolio = await client.query('SELECT * FROM portfolios WHERE id = $1', [id])
      if (!portfolio.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Portfolio was not found')
      const positions = await client.query(
        `SELECT pos.id, i.symbol, i.name, i.asset_class, pos.quantity, pos.average_cost,
                pos.cost_currency, pos.as_of,
                price.value AS latest_price, price.currency AS price_currency, price.as_of AS price_as_of,
                (pos.quantity * price.value * i.contract_multiplier)::text AS market_value
         FROM positions pos JOIN instruments i ON i.id = pos.instrument_id
         LEFT JOIN LATERAL (
           SELECT value, currency, as_of FROM price_observations
           WHERE instrument_id = i.id AND approval_status = 'approved'
           ORDER BY as_of DESC LIMIT 1
         ) price ON true
         WHERE pos.portfolio_id = $1 ORDER BY abs(pos.quantity * COALESCE(price.value, 0)) DESC`,
        [id],
      )
      const nav = await client.query('SELECT * FROM nav_snapshots WHERE portfolio_id = $1 ORDER BY nav_date DESC, created_at DESC LIMIT 30', [id])
      return { ...portfolio.rows[0], positions: positions.rows, navHistory: nav.rows }
    })
    return sendData(reply, request, detail)
  })

  app.post('/api/v1/portfolios', { preHandler: [auth.authenticate, auth.requireCapability('portfolio.create')] }, async (request, reply) => {
    const body = parseBody(z.object({
      code: z.string().regex(/^[A-Z0-9_-]{2,30}$/),
      name: z.string().trim().min(2).max(160),
      strategy: z.string().trim().min(2).max(120),
      accountingModel: z.enum(['pooled', 'segregated', 'hybrid']),
      baseCurrency: z.string().regex(/^[A-Z]{3}$/),
      navFrequency: z.enum(['daily', 'weekly', 'monthly', 'on_demand']).default('daily'),
      cutoffTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).default('16:00:00'),
    }), request)
    const key = idempotencyKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'portfolio.create',
      requestBody: body,
      execute: async () => {
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO portfolios (
             organization_id, code, name, strategy, accounting_model, base_currency,
             nav_frequency, cutoff_time, created_by, updated_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id, version`,
          [context.organizationId, body.code, body.name, body.strategy, body.accountingModel, body.baseCurrency, body.navFrequency, body.cutoffTime, context.userId],
        )
        const portfolio = created.rows[0]!
        const accounts = [
          ['CASH', 'Custody Cash', 'asset'],
          ['INVESTMENTS', 'Investment Assets', 'asset'],
          ['RECEIVABLE', 'Receivables', 'asset'],
          ['INVESTOR_CAPITAL', 'Investor Capital', 'equity'],
          ['FEE_INCOME', 'Fee Income', 'income'],
          ['MANAGEMENT_FEE_EXPENSE', 'Management and Performance Fee Expense', 'expense'],
          ['TRADING_FEE_EXPENSE', 'Trading Fee Expense', 'expense'],
          ['REALIZED_GAIN_LOSS', 'Realized Gain or Loss', 'income'],
          ['FEE_PAYABLE', 'Accrued Fee Payable', 'liability'],
          ['EXPENSE_PAYABLE', 'Accrued Expense Payable', 'liability'],
          ['ROUNDING', 'Rounding and Suspense', 'suspense'],
        ] as const
        for (const [code, name, type] of accounts) {
          await client.query(
            `INSERT INTO ledger_accounts (organization_id, portfolio_id, code, name, account_type, currency)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [context.organizationId, portfolio.id, code, name, type, body.baseCurrency],
          )
        }
        const correlationId = randomUUID()
        await recordAudit(client, {
          organizationId: context.organizationId,
          actorId: context.userId,
          action: 'portfolio.created',
          objectType: 'portfolio',
          objectId: portfolio.id,
          objectVersion: portfolio.version,
          source: 'api',
          correlationId,
          afterState: body,
        })
        return { status: 201, body: { id: portfolio.id, version: portfolio.version, status: 'active', correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.get('/api/v1/investors', { preHandler: [auth.authenticate, auth.requireCapability('investor.read')] }, async (request, reply) => {
    const query = parseQuery(z.object({ search: z.string().trim().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), request)
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => {
      const result = await client.query(
        `SELECT i.id, i.reference, i.display_name AS "displayName", i.legal_name AS "legalName",
                i.investor_type AS "investorType", i.country_code AS "countryCode", i.email,
                i.kyc_status AS "kycStatus", i.screening_status AS "screeningStatus",
                i.risk_rating AS "riskRating", i.status, i.version,
                count(ia.id)::integer AS "accountCount"
         FROM investors i LEFT JOIN investor_accounts ia ON ia.investor_id = i.id
         WHERE ($1::text IS NULL OR i.display_name ILIKE '%' || $1 || '%' OR i.reference ILIKE '%' || $1 || '%')
         GROUP BY i.id ORDER BY i.display_name LIMIT $2`,
        [query.search ?? null, query.limit],
      )
      return result.rows
    })
    return sendData(reply, request, rows)
  })

  app.get('/api/v1/investors/:id', { preHandler: [auth.authenticate, auth.requireCapability('investor.read')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const context = request.auth!
    const detail = await database.withAccess(context, async (client) => {
      const investor = await client.query('SELECT * FROM investors WHERE id = $1', [id])
      if (!investor.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Investor was not found')
      const accounts = await client.query(
        `SELECT ia.*, p.name AS portfolio_name,
                COALESCE(sum(ul.current_units), 0)::text AS current_units,
                latest.nav_per_unit,
                (COALESCE(sum(ul.current_units), 0) * COALESCE(latest.nav_per_unit, 0))::text AS current_value
         FROM investor_accounts ia JOIN portfolios p ON p.id = ia.portfolio_id
         LEFT JOIN unit_lots ul ON ul.investor_account_id = ia.id
         LEFT JOIN LATERAL (
           SELECT nav_per_unit FROM nav_snapshots
           WHERE portfolio_id = ia.portfolio_id AND is_final = true ORDER BY nav_date DESC LIMIT 1
         ) latest ON true
         WHERE ia.investor_id = $1
         GROUP BY ia.id, p.name, latest.nav_per_unit ORDER BY p.name`,
        [id],
      )
      const movements = await client.query(
        `SELECT cm.* FROM cash_movements cm JOIN investor_accounts ia ON ia.id = cm.investor_account_id
         WHERE ia.investor_id = $1 ORDER BY cm.created_at DESC LIMIT 100`,
        [id],
      )
      return { ...investor.rows[0], accounts: accounts.rows, cashMovements: movements.rows }
    })
    return sendData(reply, request, detail)
  })

  app.post('/api/v1/investors', { preHandler: [auth.authenticate, auth.requireCapability('investor.create')] }, async (request, reply) => {
    const body = parseBody(z.object({
      reference: z.string().min(3).max(100),
      displayName: z.string().trim().min(2).max(160),
      legalName: z.string().trim().min(2).max(240),
      investorType: z.enum(['individual', 'company', 'trust', 'fund', 'other']),
      countryCode: z.string().regex(/^[A-Z]{2}$/),
      email: z.string().email().optional(),
      riskRating: z.enum(['low', 'standard', 'high']).default('standard'),
    }), request)
    const key = idempotencyKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'investor.create',
      requestBody: body,
      execute: async () => {
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO investors (
             organization_id, reference, display_name, legal_name, investor_type,
             country_code, email, risk_rating, created_by, updated_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id, version`,
          [context.organizationId, body.reference, body.displayName, body.legalName, body.investorType, body.countryCode, body.email ?? null, body.riskRating, context.userId],
        )
        const investor = created.rows[0]!
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'investor.created', objectType: 'investor', objectId: investor.id, objectVersion: investor.version, source: 'api', correlationId, afterState: body })
        return { status: 201, body: { id: investor.id, version: investor.version, status: 'draft', correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/investor-accounts', { preHandler: [auth.authenticate, auth.requireCapability('investor.account.create')] }, async (request, reply) => {
    const body = parseBody(z.object({
      investorId: uuid,
      portfolioId: uuid,
      reference: z.string().min(3).max(100),
      accountingModel: z.enum(['pooled', 'segregated']),
      seriesCode: z.string().max(50).optional(),
      baseCurrency: z.string().regex(/^[A-Z]{3}$/),
    }), request)
    const key = idempotencyKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'investor_account.create',
      requestBody: body,
      execute: async () => {
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO investor_accounts (
             organization_id, investor_id, portfolio_id, reference, accounting_model, series_code, base_currency
           ) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, version`,
          [context.organizationId, body.investorId, body.portfolioId, body.reference, body.accountingModel, body.seriesCode ?? null, body.baseCurrency],
        )
        const account = created.rows[0]!
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'investor_account.created', objectType: 'investor_account', objectId: account.id, objectVersion: account.version, source: 'api', correlationId, afterState: body })
        return { status: 201, body: { id: account.id, version: account.version, status: 'active', correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/investors/:id/bank-destinations', { preHandler: [auth.authenticate, auth.requireCapability('investor.bank.create')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({
      label: z.string().min(2).max(100),
      accountHolder: z.string().min(2).max(200),
      accountIdentifier: z.string().min(4).max(200),
      bankName: z.string().min(2).max(160),
      countryCode: z.string().regex(/^[A-Z]{2}$/),
      currency: z.string().regex(/^[A-Z]{3}$/),
    }), request)
    const key = idempotencyKey(request)
    const context = request.auth!
    const result = await database.withAccess(context, (client) => executeIdempotent(client, {
      organizationId: context.organizationId,
      key,
      command: 'bank_destination.create',
      requestBody: { ...body, accountIdentifier: '[REDACTED]' },
      execute: async () => {
        const created = await client.query<{ id: string; version: number }>(
          `INSERT INTO bank_destinations (
             organization_id, investor_id, label, account_holder, account_identifier_ciphertext,
             bank_name, country_code, currency, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, version`,
          [context.organizationId, id, body.label, body.accountHolder, encryptSecret(body.accountIdentifier, encryptionKey), body.bankName, body.countryCode, body.currency, context.userId],
        )
        const destination = created.rows[0]!
        const correlationId = randomUUID()
        await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'bank_destination.created', objectType: 'bank_destination', objectId: destination.id, objectVersion: destination.version, source: 'api', correlationId, afterState: { ...body, accountIdentifier: '[REDACTED]' } })
        return { status: 201, body: { id: destination.id, version: destination.version, verificationStatus: 'pending', correlationId } }
      },
    }))
    return sendData(reply, request, result.body, result.status)
  })

  app.post('/api/v1/bank-destinations/:id/verify', { preHandler: [auth.authenticate, auth.requireCapability('investor.bank.verify')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ expectedVersion: z.number().int().positive(), decisionNote: z.string().trim().min(8).max(500) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const current = await client.query<{ created_by: string; version: number }>('SELECT created_by, version FROM bank_destinations WHERE id = $1 FOR UPDATE', [id])
      const destination = current.rows[0]
      if (!destination) throw new AppError(404, 'NOT_FOUND', 'Bank destination was not found')
      if (destination.created_by === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The creator cannot verify the same bank destination')
      if (destination.version !== body.expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'The bank destination changed and must be reviewed again')
      await client.query("UPDATE bank_destinations SET verification_status = 'verified', verified_at = now(), verified_by = $2, version = version + 1 WHERE id = $1", [id, context.userId])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'bank_destination.verified', objectType: 'bank_destination', objectId: id, objectVersion: destination.version + 1, reason: body.decisionNote, source: 'api', correlationId })
      return { id, verificationStatus: 'verified', version: destination.version + 1, correlationId }
    })
    return sendData(reply, request, result)
  })

  app.get('/api/v1/instruments', { preHandler: [auth.authenticate, auth.requireCapability('market_data.read')] }, async (request, reply) => {
    const context = request.auth!
    const rows = await database.withAccess(context, async (client) => (await client.query('SELECT * FROM instruments ORDER BY symbol')).rows)
    return sendData(reply, request, rows)
  })

  app.post('/api/v1/instruments', { preHandler: [auth.authenticate, auth.requireCapability('market_data.write')] }, async (request, reply) => {
    const body = parseBody(z.object({ symbol: z.string().min(1).max(40), name: z.string().min(2).max(160), assetClass: z.string().min(2).max(80), quoteCurrency: z.string().regex(/^[A-Z]{3}$/), quantityScale: z.number().int().min(0).max(18).default(8), priceScale: z.number().int().min(0).max(18).default(8), contractMultiplier: decimalString.default('1') }), request)
    const context = request.auth!
    const row = await database.withAccess(context, async (client) => {
      const result = await client.query(
        `INSERT INTO instruments (organization_id, symbol, name, asset_class, quote_currency, quantity_scale, price_scale, contract_multiplier)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [context.organizationId, body.symbol, body.name, body.assetClass, body.quoteCurrency, body.quantityScale, body.priceScale, body.contractMultiplier],
      )
      return result.rows[0]
    })
    return sendData(reply, request, row, 201)
  })

  app.post('/api/v1/market-data/prices', { preHandler: [auth.authenticate, auth.requireCapability('market_data.write')] }, async (request, reply) => {
    const body = parseBody(z.object({
      instrumentId: uuid,
      value: decimalString,
      currency: z.string().regex(/^[A-Z]{3}$/),
      priceType: z.enum(['close', 'last', 'bid', 'ask', 'mid', 'mark', 'manual']),
      source: z.string().min(2).max(120),
      providerReference: z.string().max(200).optional(),
      observedAt: z.string().datetime(),
      asOf: z.string().datetime(),
      evidenceHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
      overrideReason: z.string().trim().min(8).max(500).optional(),
      expiresAt: z.string().datetime().optional(),
    }), request)
    const context = request.auth!
    const manual = body.priceType === 'manual'
    if (manual && !context.capabilities.has('price.override') && !context.capabilities.has('*')) throw new AppError(403, 'PERMISSION_DENIED', 'Capability price.override is required')
    if (manual && (!body.overrideReason || !body.expiresAt)) throw new AppError(400, 'OVERRIDE_CONTEXT_REQUIRED', 'Manual prices require a reason and expiry')
    const result = await database.withAccess(context, async (client) => {
      const created = await client.query<{ id: string }>(
        `INSERT INTO price_observations (
           organization_id, instrument_id, value, currency, price_type, source, provider_reference,
           observed_at, as_of, quality_status, approval_status, override_reason, expires_at, evidence_hash, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [context.organizationId, body.instrumentId, body.value, body.currency, body.priceType, body.source, body.providerReference ?? null, body.observedAt, body.asOf, manual ? 'overridden' : 'fresh', manual ? 'pending' : 'approved', body.overrideReason ?? null, body.expiresAt ?? null, body.evidenceHash ?? null, context.userId],
      )
      const priceId = created.rows[0]!.id
      if (manual) {
        await client.query(
          `INSERT INTO approvals (organization_id, object_type, object_id, object_version, stage, maker_id, policy_version, checklist)
           VALUES ($1, 'price_observation', $2, 1, 1, $3, 'price-override-policy-v1', $4::jsonb)`,
          [context.organizationId, priceId, context.userId, JSON.stringify([{ code: 'source_compared', status: 'pending' }, { code: 'impact_reviewed', status: 'pending' }])],
        )
      }
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: manual ? 'price.override_requested' : 'price.ingested', objectType: 'price_observation', objectId: priceId, objectVersion: 1, reason: body.overrideReason, source: body.source, correlationId, afterState: { ...body, approvalStatus: manual ? 'pending' : 'approved' } })
      return { id: priceId, approvalStatus: manual ? 'pending' : 'approved', correlationId }
    })
    return sendData(reply, request, result, 201)
  })

  app.post('/api/v1/market-data/prices/:id/approve', { preHandler: [auth.authenticate, auth.requireCapability('price.override.approve')] }, async (request, reply) => {
    const { id } = parseParams(z.object({ id: uuid }), request)
    const body = parseBody(z.object({ decisionNote: z.string().trim().min(8).max(500), acknowledged: z.literal(true) }), request)
    const context = request.auth!
    const result = await database.withAccess(context, async (client) => {
      const approval = await client.query<{ approval_id: string; maker_id: string }>(
        `SELECT a.id AS approval_id, a.maker_id FROM approvals a
         JOIN price_observations po ON po.id = a.object_id
         WHERE a.object_type = 'price_observation' AND a.object_id = $1 AND a.decision = 'pending'
         FOR UPDATE OF a, po`,
        [id],
      )
      const pending = approval.rows[0]
      if (!pending) throw new AppError(404, 'NOT_FOUND', 'Pending price override was not found')
      if (pending.maker_id === context.userId) throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The override maker cannot approve the same price')
      await client.query("UPDATE price_observations SET approval_status = 'approved' WHERE id = $1", [id])
      await client.query("UPDATE approvals SET checker_id = $2, decision = 'approved', decision_note = $3, decided_at = now() WHERE id = $1", [pending.approval_id, context.userId, body.decisionNote])
      const correlationId = randomUUID()
      await recordAudit(client, { organizationId: context.organizationId, actorId: context.userId, action: 'price.override_approved', objectType: 'price_observation', objectId: id, objectVersion: 1, reason: body.decisionNote, source: 'market_data', correlationId })
      await addOutboxEvent(client, { organizationId: context.organizationId, aggregateType: 'price_observation', aggregateId: id, aggregateVersion: 1, eventType: 'price.overridden.v1', payload: { priceObservationId: id }, correlationId })
      return { id, approvalStatus: 'approved', correlationId }
    })
    return sendData(reply, request, result)
  })
}
