export type ErrorDetail = {
  field?: string
  message: string
}

export class AppError extends Error {
  readonly statusCode: number
  readonly code: string
  readonly details: ErrorDetail[]

  constructor(statusCode: number, code: string, message: string, details: ErrorDetail[] = []) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
    this.code = code
    this.details = details
  }
}

export function assertFound<T>(value: T | null | undefined, resource: string): T {
  if (value === null || value === undefined) {
    throw new AppError(404, 'NOT_FOUND', `${resource} was not found`)
  }
  return value
}

export function assertVersion(actual: number, expected: number): void {
  if (actual !== expected) {
    throw new AppError(409, 'VERSION_CONFLICT', 'The record changed after it was loaded', [
      { field: 'expectedVersion', message: `Expected version ${expected}, current version is ${actual}` },
    ])
  }
}

