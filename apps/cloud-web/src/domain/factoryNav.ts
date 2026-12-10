import { hashOfSection } from './sections';

/**
 * How the panel and the address name a factory. Each factory has pages of its own, listed under
 * the picker in the panel while it is the current one (`factoryPicker.ts`): a new session with it
 * (its orchestrator takes the person's first message), its definition (its files) and its
 * settings, at `#/factories/<id>/<page>`, beside its runs, which are the Runs list narrowed to it
 * (`#/runs?factory=<id>`). `#/factories` alone is the Factories page, a section of its own that
 * lists every factory the person sees.
 */

/** What the address names where a section's id would be: the Factories page, and every factory page. */
export const FACTORIES_ID = 'factories';

/**
 * A factory's pages, in the order the panel lists them: New session first, where the person
 * starts something with it, then its automations, its definition and its settings. Its runs sit
 * between New session and Automations in the panel, as the Runs list narrowed to it, which is no
 * page of its own.
 */
export const FACTORY_PAGES = ['session', 'automations', 'definition', 'settings'] as const;

export type FactoryPageId = (typeof FACTORY_PAGES)[number];

/**
 * The page a factory opens on when none is named (its name in the bar, `#/factories/<id>`, a
 * page this build does not have, a factory picked from Overview): its definition.
 */
export const DEFAULT_FACTORY_PAGE: FactoryPageId = 'definition';

/**
 * A factory's Settings modal subsections, in the order its nav lists them: General first
 * (identity, team, files source), then MCP servers and Slack.
 */
export const FACTORY_SETTINGS_SECTIONS = ['general', 'mcps', 'slack'] as const;

export type FactorySettingsSectionId = (typeof FACTORY_SETTINGS_SECTIONS)[number];

/**
 * The subsection a factory's Settings modal opens on when none is named
 * (`#/factories/<id>/settings`, or a subsection this build does not have): General.
 */
export const DEFAULT_FACTORY_SETTINGS_SECTION: FactorySettingsSectionId = 'general';

/** A factory's page, as the address names it. */
export type FactoryRoute = {
  factoryId: string;
  page: FactoryPageId;
  /** The automation open on the Automations page (`#/factories/<id>/automations/<name>`), if any. */
  automation?: string;
  /** The subsection open in the factory's Settings modal (`#/factories/<id>/settings/<section>`), if any. */
  settingsSection?: FactorySettingsSectionId;
};

const FACTORIES_HASH = /^#\/factories(?:\/([^/?]*))?(?:\/([^/?]*))?(?:\/([^/?]*))?(?:[/?].*)?$/s;

function isFactoryPage(value: string | undefined): value is FactoryPageId {
  return (FACTORY_PAGES as ReadonlyArray<string | undefined>).includes(value);
}

function isFactorySettingsSection(value: string | undefined): value is FactorySettingsSectionId {
  return (FACTORY_SETTINGS_SECTIONS as ReadonlyArray<string | undefined>).includes(value);
}

/**
 * The factory page a hash names, or null for a hash that names none: one outside the factories,
 * or `#/factories` alone, which is the Factories page (`sectionIdOfHash` reads it as that
 * section). A factory with no page named, or one this build does not have, opens its definition
 * (`DEFAULT_FACTORY_PAGE`), so every address made before stays good. An id that cannot be
 * decoded names none, and so opens the Factories page.
 */
export function factoryRouteOfHash(hash: string): FactoryRoute | null {
  const match = FACTORIES_HASH.exec(hash);
  if (!match) return null;
  const [, encoded, page, encodedItem] = match;
  if (!encoded) return null;
  try {
    const factoryId = decodeURIComponent(encoded);
    const resolvedPage = isFactoryPage(page) ? page : DEFAULT_FACTORY_PAGE;
    if (resolvedPage === 'automations' && encodedItem) {
      const automation = decodeURIComponent(encodedItem);
      if (automation !== '') return { factoryId, page: resolvedPage, automation };
    }
    if (resolvedPage === 'settings' && encodedItem) {
      const section = decodeURIComponent(encodedItem);
      if (isFactorySettingsSection(section)) {
        return { factoryId, page: resolvedPage, settingsSection: section };
      }
    }
    return { factoryId, page: resolvedPage };
  } catch {
    return null;
  }
}

/**
 * The subsection a factory's Settings modal shows: the named subsection when this build has it,
 * else General (`DEFAULT_FACTORY_SETTINGS_SECTION`).
 */
export function factorySettingsSectionOf(section: string | undefined): FactorySettingsSectionId {
  return isFactorySettingsSection(section) ? section : DEFAULT_FACTORY_SETTINGS_SECTION;
}

/** The hash that opens a factory's page, its definition when none is named. */
export function hashOfFactoryPage(factoryId: string, page: FactoryPageId = DEFAULT_FACTORY_PAGE) {
  return `${hashOfSection(FACTORIES_ID)}/${encodeURIComponent(factoryId)}/${page}`;
}

/**
 * The hash that opens a factory's Settings modal, optionally on a specific subsection
 * (`#/factories/<id>/settings/<section>`).
 */
export function hashOfFactorySettings(
  factoryId: string,
  section?: FactorySettingsSectionId,
): string {
  const base = hashOfFactoryPage(factoryId, 'settings');
  return section ? `${base}/${section}` : base;
}

/** The hash that opens one automation inside a factory's Automations page. */
export function hashOfFactoryAutomation(factoryId: string, automationName: string): string {
  return `${hashOfFactoryPage(factoryId, 'automations')}/${encodeURIComponent(automationName)}`;
}

/**
 * The colours a factory's tile can wear, Radix's scales that carry white text, picked by its id
 * (`factoryHue`), so a factory keeps its colour whatever it is renamed to.
 */
export const FACTORY_HUES = [
  'tomato',
  'orange',
  'grass',
  'teal',
  'cyan',
  'blue',
  'iris',
  'plum',
  'pink',
  'jade',
] as const;

export type FactoryHue = (typeof FACTORY_HUES)[number];

/** A factory's tile colour, the same for its id every time. */
export function factoryHue(factoryId: string): FactoryHue {
  // FNV-1a over the id's code units: small, stable and spread enough for a handful of colours.
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < factoryId.length; index++) {
    hash ^= factoryId.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return FACTORY_HUES[(hash >>> 0) % FACTORY_HUES.length] ?? FACTORY_HUES[0];
}
