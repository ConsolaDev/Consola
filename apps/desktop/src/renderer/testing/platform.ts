/**
 * The browser tests run as macOS whatever the computer under them: Consola
 * ships on macOS alone, and `utils/platform.ts` reads `navigator.platform`
 * once, as it loads. `setup.ts` imports this first, before anything that
 * could load it. A test of the other platform's branch tests the pure
 * function that takes a platform (`shared/shortcuts.ts`) in a unit test.
 */
Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
