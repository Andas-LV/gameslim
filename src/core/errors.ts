import type { ErrorCode } from '../shared/types'

export class AppError extends Error {
  constructor(readonly code: ErrorCode, detail?: string) {
    super(detail ?? code)
  }
}
