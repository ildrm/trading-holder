import { randomUUID } from 'node:crypto'
import cookie from '@fastify/cookie'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import Fastify, { type FastifyInstance } from 'fastify'
import pg from 'pg'
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client'
import type { AppConfig } from './config.js'
import { Database } from './database/client.js'
import { registerAuditRoutes } from './modules/audit/routes.js'
import { registerAdminRoutes } from './modules/admin/routes.js'
import { registerAuthRoutes } from './modules/auth/routes.js'
import { AuthService } from './modules/auth/service.js'
import { registerCatalogRoutes } from './modules/catalog/routes.js'
import { registerDashboardRoutes } from './modules/dashboard/routes.js'
import { registerDepositRoutes } from './modules/deposits/routes.js'
import { registerFeeRoutes } from './modules/fees/routes.js'
import { registerLedgerRoutes } from './modules/ledger/routes.js'
import { registerNavRoutes } from './modules/nav/routes.js'
import { registerNotificationRoutes } from './modules/notifications/routes.js'
import { registerPerformanceRoutes } from './modules/performance/routes.js'
import { registerPortalRoutes } from './modules/portal/routes.js'
import { registerReconciliationRoutes } from './modules/reconciliation/routes.js'
import { registerReportRoutes } from './modules/reports/routes.js'
import { registerRiskRoutes } from './modules/risk/routes.js'
import { registerSubscriptionRoutes } from './modules/subscriptions/routes.js'
import { registerTradingRoutes } from './modules/trading/routes.js'
import { registerWithdrawalRoutes } from './modules/withdrawals/routes.js'
import { AppError } from './shared/errors.js'
import { sendData } from './shared/http.js'

const { DatabaseError } = pg

export type Application = {
  app: FastifyInstance
  database: Database
}

function databaseError(error: InstanceType<typeof DatabaseError>): AppError | null {
  if (error.code === '23505') return new AppError(409, 'UNIQUE_CONSTRAINT', 'A record with the same unique identity already exists')
  if (error.code === '23503') return new AppError(422, 'REFERENCE_CONSTRAINT', 'A referenced record does not exist or is still in use')
  if (error.code === '23514' || error.code === '23000') return new AppError(422, 'FINANCIAL_CONSTRAINT', 'A financial integrity constraint rejected the operation')
  if (error.code === '22P02') return new AppError(400, 'INVALID_IDENTIFIER', 'An identifier or value has an invalid format')
  return null
}

export async function createApplication(config: AppConfig): Promise<Application> {
  const app = Fastify({
    trustProxy: config.TRUST_PROXY,
    genReqId: (request) => {
      const supplied = request.headers['x-request-id']
      return typeof supplied === 'string' && /^[A-Za-z0-9_.:-]{8,100}$/.test(supplied) ? supplied : randomUUID()
    },
    logger: config.LOG_LEVEL === 'silent' ? false : {
      level: config.LOG_LEVEL,
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'req.body.password', 'req.body.mfaCode', 'req.body.accountIdentifier'],
        censor: '[REDACTED]',
      },
    },
    bodyLimit: 1_048_576,
    requestTimeout: 30_000,
  })
  const database = new Database(config)
  const auth = new AuthService(database, config)
  app.decorateRequest('auth', null)

  await app.register(cookie)
  await app.register(cors, {
    origin: config.APP_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'Idempotency-Replayed'],
    maxAge: 600,
  })
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: config.NODE_ENV === 'production' ? { maxAge: 31_536_000, includeSubDomains: true, preload: true } : false,
  })
  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_MAX,
    timeWindow: '1 minute',
    keyGenerator: (request) => `${request.ip}:${request.headers['x-forwarded-host'] ?? request.hostname}`,
  })

  if (config.OPENAPI_ENABLED) {
    await app.register(swagger, {
      openapi: {
        info: { title: 'Madar API', description: 'Investment operations and accounting API', version: '1.0.0' },
        servers: [{ url: '/api/v1' }],
      },
    })
    await app.register(swaggerUi, { routePrefix: '/documentation' })
  }

  const registry = new Registry()
  collectDefaultMetrics({ register: registry, prefix: 'madar_' })
  const requestDuration = new Histogram({
    name: 'madar_http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  })
  const requestErrors = new Counter({
    name: 'madar_http_errors_total',
    help: 'HTTP responses with status code 500 or higher',
    labelNames: ['method', 'route'],
    registers: [registry],
  })
  const requestStartTimes = new WeakMap<object, bigint>()
  app.addHook('onRequest', async (request) => {
    requestStartTimes.set(request, process.hrtime.bigint())
  })
  app.addHook('onResponse', async (request, reply) => {
    const started = requestStartTimes.get(request)
    if (typeof started === 'bigint') {
      const seconds = Number(process.hrtime.bigint() - started) / 1_000_000_000
      requestDuration.observe({ method: request.method, route: request.routeOptions.url ?? 'unknown', status_code: String(reply.statusCode) }, seconds)
    }
    if (reply.statusCode >= 500) requestErrors.inc({ method: request.method, route: request.routeOptions.url ?? 'unknown' })
  })

  app.get('/health/live', async (request, reply) => sendData(reply, request, { status: 'ok' }))
  app.get('/health/ready', async (request, reply) => {
    const ready = await database.ready().catch(() => false)
    if (!ready) throw new AppError(503, 'DATABASE_UNAVAILABLE', 'The database is not ready')
    return sendData(reply, request, { status: 'ready' })
  })
  app.get('/metrics', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${config.METRICS_BEARER_TOKEN}`) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'A valid metrics token is required')
    reply.header('Content-Type', registry.contentType)
    return reply.send(await registry.metrics())
  })

  await registerAuthRoutes(app, auth)
  await registerAdminRoutes(app, database, auth, config)
  await registerDashboardRoutes(app, database, auth)
  await registerDepositRoutes(app, database, auth)
  await registerCatalogRoutes(app, database, auth, config.DATA_ENCRYPTION_KEY)
  await registerLedgerRoutes(app, database, auth)
  await registerNavRoutes(app, database, auth)
  await registerNotificationRoutes(app, database, auth)
  await registerPerformanceRoutes(app, database, auth)
  await registerPortalRoutes(app, database, auth)
  await registerWithdrawalRoutes(app, database, auth)
  await registerSubscriptionRoutes(app, database, auth)
  await registerFeeRoutes(app, database, auth)
  await registerTradingRoutes(app, database, auth)
  await registerReconciliationRoutes(app, database, auth)
  await registerReportRoutes(app, database, auth)
  await registerRiskRoutes(app, database, auth)
  await registerAuditRoutes(app, database, auth)

  app.setNotFoundHandler((request, reply) => reply.status(404).send({
    error: { code: 'ROUTE_NOT_FOUND', message: 'The requested route does not exist', details: [] },
    meta: { requestId: request.id, timestamp: new Date().toISOString() },
  }))
  app.setErrorHandler((error, request, reply) => {
    const mapped = error instanceof AppError
      ? error
      : error instanceof DatabaseError
        ? databaseError(error) ?? new AppError(500, 'DATABASE_ERROR', 'The database operation failed')
        : typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 429
          ? new AppError(429, 'RATE_LIMITED', 'Too many requests')
          : new AppError(500, 'INTERNAL_ERROR', 'An unexpected server error occurred')
    if (mapped.statusCode >= 500) request.log.error({ err: error, requestId: request.id }, 'Request failed')
    else request.log.info({ errorCode: mapped.code, requestId: request.id }, 'Request rejected')
    return reply.status(mapped.statusCode).send({
      error: { code: mapped.code, message: mapped.message, details: mapped.details },
      meta: { requestId: request.id, timestamp: new Date().toISOString() },
    })
  })
  app.addHook('onClose', async () => database.close())
  return { app, database }
}
