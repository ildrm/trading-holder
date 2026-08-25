import { existsSync } from 'node:fs'
import { z } from 'zod'

if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

const booleanValue = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  APP_ORIGIN: z.string().url().default('http://127.0.0.1:4173'),
  TRUST_PROXY: booleanValue,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  OPENAPI_ENABLED: booleanValue,
  DATABASE_URL: z.string().min(1),
  DATABASE_ADMIN_URL: z.string().min(1).optional(),
  DATABASE_APP_USER: z.string().regex(/^[a-z_][a-z0-9_]*$/).default('madar_app'),
  DATABASE_APP_PASSWORD: z.string().min(16).optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(100).default(20),
  DATABASE_SSL: booleanValue,
  PASSWORD_PEPPER: z.string().min(32),
  DATA_ENCRYPTION_KEY: z.string().min(1),
  SESSION_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_-]+$/).default('madar_session'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(1_440).default(30),
  RATE_LIMIT_MAX: z.coerce.number().int().min(10).max(10_000).default(120),
  METRICS_BEARER_TOKEN: z.string().min(24),
  WEBHOOK_ALLOWED_HOSTS: z.string().default(''),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(2_000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(200).default(50),
  BOOTSTRAP_ORGANIZATION_NAME: z.string().min(1).optional(),
  BOOTSTRAP_ORGANIZATION_SLUG: z.string().regex(/^[a-z0-9-]+$/).optional(),
  BOOTSTRAP_ADMIN_NAME: z.string().min(1).optional(),
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(12).optional(),
})

export type AppConfig = ReturnType<typeof loadConfig>

export function loadConfig(environment: NodeJS.ProcessEnv = process.env) {
  const parsed = environmentSchema.safeParse(environment)
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
    throw new Error(`Invalid environment configuration: ${details}`)
  }

  const encryptionKey = Buffer.from(parsed.data.DATA_ENCRYPTION_KEY, 'base64')
  if (encryptionKey.length !== 32) {
    throw new Error('DATA_ENCRYPTION_KEY must decode to exactly 32 bytes')
  }

  if (parsed.data.NODE_ENV === 'production' && !parsed.data.DATABASE_ADMIN_URL) {
    return parsed.data
  }

  return parsed.data
}
