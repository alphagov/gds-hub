import type { ErrorStatus } from "../site-map.js";

/** An error that maps to one of the error pages. Anything else becomes a 500. */
export class HttpError extends Error {
  readonly status: ErrorStatus;

  constructor(status: ErrorStatus, message = `HTTP ${status}`) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/**
 * A 403 for someone who is signed in but whose role isn't high enough. Its
 * page tells them to ask a Hub admin, rather than the general 403 page.
 */
export class NoPermissionError extends HttpError {
  constructor() {
    super(403, "the role is not high enough");
    this.name = "NoPermissionError";
  }
}
