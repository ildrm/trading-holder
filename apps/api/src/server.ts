import { loadConfig } from './config.js'
import { createApplication } from './app.js'

const config = loadConfig()
const { app } = await createApplication(config)

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'Graceful shutdown started')
  await app.close()
  process.exit(0)
}

process.once('SIGTERM', () => void shutdown('SIGTERM'))
process.once('SIGINT', () => void shutdown('SIGINT'))

try {
  await app.listen({ host: config.API_HOST, port: config.API_PORT })
} catch (error) {
  app.log.error(error)
  process.exit(1)
}

