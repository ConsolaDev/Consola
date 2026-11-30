import type { SecretProviderDriver } from './core/driver.ts';
import { makeSecretProviderDefinitionRegistry } from './core/definition.ts';

/**
 * The secret providers settings may name: none. t3 read secrets through 1Password
 * (`secret-provider-onepassword`), which Consola left behind with t3 (42.54, CON-222): Consola
 * keeps secrets as names each runner binds. So a settings write that names a secret provider is
 * refused, and a secret reference in an instance's settings reads as unreadable.
 */
export const BUILT_IN_SECRET_PROVIDER_DRIVER_LIST: readonly SecretProviderDriver[] = [];

export const secretProviderDefinitions = makeSecretProviderDefinitionRegistry([]);
