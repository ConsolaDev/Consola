/**
 * The fake bridge every browser test shares (`fakeBridge.ts`), installed on
 * `window` as this module loads: `setup.ts` imports it before any renderer
 * module, and resets it after each test.
 */
import { installFakeBridge } from './fakeBridge';

export const fake = installFakeBridge();
