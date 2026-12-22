import { ValidationPipeOptions } from '@nestjs/common';

/**
 * Options for the app-wide ValidationPipe (see main.ts).
 * - whitelist: properties without validation decorators are stripped, so
 *   clients cannot set fields a DTO does not declare.
 * - transform: payloads become DTO instances; @Type() converts query strings.
 *   Implicit conversion stays off: it would turn "false" into true.
 */
export const GLOBAL_VALIDATION_OPTIONS: ValidationPipeOptions = {
  whitelist: true,
  transform: true,
};
