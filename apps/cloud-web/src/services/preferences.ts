import { isTheme } from '../domain/theme';
import type { PreferencesState, Theme, ThemeSaveAnswer } from '../domain/theme';
import { createApi } from './api';
import type { Api } from './api';

/*
 * The person's own settings, which the API keeps on their account: the same in every workspace,
 * so no call here names one. As in `api.ts`, only a 401 means signed out, and anything the call
 * does not expect is `unavailable`.
 */

const api = createApi();

const UNAVAILABLE = { kind: 'unavailable' } as const;

/** The person's settings, as their account holds them now. */
export async function loadPreferences(client: Api = api): Promise<PreferencesState> {
  try {
    const { data, response } = await client.GET('/api/me/preferences');
    if (response.status === 401) return { kind: 'signed-out' };
    if (response.status !== 200 || !isTheme(data?.theme)) return UNAVAILABLE;
    return { kind: 'loaded', theme: data.theme };
  } catch {
    return UNAVAILABLE;
  }
}

/** Keeps `theme` on the person's account, and answers what it now holds. */
export async function saveTheme(theme: Theme, client: Api = api): Promise<ThemeSaveAnswer> {
  try {
    const { data, response } = await client.PUT('/api/me/preferences/theme', { body: { theme } });
    if (response.status === 401) return { kind: 'signed-out' };
    if (response.status !== 200 || !isTheme(data?.theme)) return UNAVAILABLE;
    return { kind: 'saved', theme: data.theme };
  } catch {
    return UNAVAILABLE;
  }
}
