/** A refused provider command; its code is all that reaches the app. */
export class ProviderServiceError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'ProviderServiceError';
    this.code = code;
  }
}
