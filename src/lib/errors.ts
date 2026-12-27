export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_STATE: 409,
  RATE_LIMITED: 429,
  INVALID_CODE: 400,
  WRONG_PASSWORD: 400,
  DEMO_ACCOUNT: 409,
  EMAIL_NOT_CONFIGURED: 503,
  NOT_IMPLEMENTED: 501,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.status = ERROR_STATUS[code];
  }
}

export const validation = (message: string, details?: unknown) => new AppError('VALIDATION_ERROR', message, details);
export const unauthenticated = (message = 'Anda belum masuk. Silakan masuk lalu coba lagi.') =>
  new AppError('UNAUTHENTICATED', message);
export const forbidden = (message = 'Anda tidak berhak membuka atau mengubah data ini.') =>
  new AppError('FORBIDDEN', message);
export const notFound = (what = 'Data') => new AppError('NOT_FOUND', `${what} tidak ditemukan.`);
export const conflict = (message: string) => new AppError('CONFLICT', message);
export const invalidState = (message: string) => new AppError('INVALID_STATE', message);
