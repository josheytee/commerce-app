// uuid ships ESM only; Jest runs CommonJS.
import { randomUUID } from 'crypto';
export const v4 = (): string => randomUUID();
