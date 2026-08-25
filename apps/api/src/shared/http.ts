import type { FastifyReply, FastifyRequest } from 'fastify'
import { ZodError, type ZodType } from 'zod'
import { AppError } from './errors.js'

export function parseBody<T>(schema: ZodType<T>, request: FastifyRequest): T {
  try {
    return schema.parse(request.body)
  } catch (error) {
    if (error instanceof ZodError) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'The request body is invalid',
        error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
      )
    }
    throw error
  }
}

export function parseQuery<T>(schema: ZodType<T>, request: FastifyRequest): T {
  try {
    return schema.parse(request.query)
  } catch (error) {
    if (error instanceof ZodError) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'The query parameters are invalid',
        error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
      )
    }
    throw error
  }
}

export function parseParams<T>(schema: ZodType<T>, request: FastifyRequest): T {
  try {
    return schema.parse(request.params)
  } catch (error) {
    if (error instanceof ZodError) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'The path parameters are invalid',
        error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
      )
    }
    throw error
  }
}

export function sendData(reply: FastifyReply, request: FastifyRequest, data: unknown, statusCode = 200) {
  return reply.status(statusCode).send({
    data,
    meta: {
      requestId: request.id,
      timestamp: new Date().toISOString(),
    },
  })
}

