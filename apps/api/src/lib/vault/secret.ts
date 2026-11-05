import { inspect } from 'node:util';

/**
 * Wraps a credential so it cannot leak by accident: string conversion, JSON serialization,
 * console/pino logging and util.inspect all print `[REDACTED]`. Only `reveal()` returns
 * the value, which keeps every deliberate use greppable.
 */
export class SecretValue {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return '[REDACTED]';
  }

  toJSON(): string {
    return '[REDACTED]';
  }

  [inspect.custom](): string {
    return 'SecretValue([REDACTED])';
  }
}
