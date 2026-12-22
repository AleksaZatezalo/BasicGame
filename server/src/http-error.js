// An error that the API answers with its status and message (and any extra fields) as JSON.
export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
