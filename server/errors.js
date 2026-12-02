// Errors that are safe to show to the client. Anything else becomes a generic 500.
export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Map exceptions raised by the SQL functions (RAISE EXCEPTION 'CODE') to client errors.
const DB_ERRORS = {
  CODE_INACTIVE: [403, 'This access code is not active.'],
  WRONG_PRODUCT: [403, 'This access code does not include that product.'],
  JOB_IN_PROGRESS: [409, 'A generation is already in progress for this code. Please wait for it to finish.'],
  NO_CREDITS: [403, 'This access code has no generation credits left for that product.'],
  JOB_NOT_FOUND: [404, 'Generation job not found.'],
  CODE_NOT_FOUND: [404, 'Access code not found.'],
  BAD_STATUS: [400, 'Invalid status.'],
};

export function fromDbError(error) {
  const key = Object.keys(DB_ERRORS).find((k) => String(error?.message || '').includes(k));
  if (!key) return error;
  const [status, message] = DB_ERRORS[key];
  return new AppError(status, key, message);
}
