// One error type for every "the caller did something wrong" answer. Routes throw it, app.ts turns it into JSON.
export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const badRequest = (message: string, code = 'BAD_REQUEST') => new HttpError(400, code, message);
export const notFound = (what: string) => new HttpError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string) => new HttpError(409, code, message);
/** The request is well formed but names an id that does not exist or does not fit (a body id, not a path id). */
export const unprocessable = (code: string, message: string) => new HttpError(422, code, message);
