import { describe, expect, it } from 'vitest';
import { FACTORY_PAGE_LABELS } from './factoryMessages';
import {
  DEFAULT_FACTORY_PAGE,
  DEFAULT_FACTORY_SETTINGS_SECTION,
  FACTORIES_ID,
  FACTORY_HUES,
  FACTORY_PAGES,
  FACTORY_SETTINGS_SECTIONS,
  factoryHue,
  factoryRouteOfHash,
  factorySettingsSectionOf,
  hashOfFactoryAutomation,
  hashOfFactoryPage,
  hashOfFactorySettings,
} from './factoryNav';
import { sectionIdOfHash } from './sections';

describe("a factory's pages", () => {
  it('are a new session with it, its automations, its definition, then its settings, each with a label', () => {
    expect(FACTORY_PAGES).toEqual(['session', 'automations', 'definition', 'settings']);
    expect(FACTORY_PAGES.map((page) => FACTORY_PAGE_LABELS[page])).toEqual([
      'New session',
      'Automations',
      'Factory definition',
      'Settings',
    ]);
  });

  it('open on its definition when none is named', () => {
    expect(DEFAULT_FACTORY_PAGE).toBe('definition');
  });

  it('list its settings subsections in nav order, defaulting to general', () => {
    expect(FACTORY_SETTINGS_SECTIONS).toEqual(['general', 'mcps', 'slack']);
    expect(DEFAULT_FACTORY_SETTINGS_SECTION).toBe('general');
  });
});

describe('the address of a factory page', () => {
  it('is #/factories/<id>/<page>, its definition when none is named', () => {
    expect(hashOfFactoryPage('f-1', 'settings')).toBe('#/factories/f-1/settings');
    expect(hashOfFactoryPage('f-1', 'automations')).toBe('#/factories/f-1/automations');
    expect(hashOfFactoryPage('f-1', 'session')).toBe('#/factories/f-1/session');
    expect(hashOfFactoryPage('f-1')).toBe('#/factories/f-1/definition');
    expect(hashOfFactoryAutomation('f-1', 'review-pull-requests')).toBe(
      '#/factories/f-1/automations/review-pull-requests',
    );
    expect(hashOfFactorySettings('f-1')).toBe('#/factories/f-1/settings');
    expect(hashOfFactorySettings('f-1', 'general')).toBe('#/factories/f-1/settings/general');
    expect(hashOfFactorySettings('f-1', 'mcps')).toBe('#/factories/f-1/settings/mcps');
    expect(hashOfFactorySettings('f-1', 'slack')).toBe('#/factories/f-1/settings/slack');
  });

  it('reads back what it writes, any id included', () => {
    for (const id of ['f-1', 'a b/c?d', '9b7c…']) {
      for (const page of FACTORY_PAGES) {
        expect(factoryRouteOfHash(hashOfFactoryPage(id, page))).toEqual({
          factoryId: id,
          page,
        });
      }
      expect(factoryRouteOfHash(hashOfFactoryAutomation(id, 'review-pr'))).toEqual({
        factoryId: id,
        page: 'automations',
        automation: 'review-pr',
      });
      for (const section of FACTORY_SETTINGS_SECTIONS) {
        expect(factoryRouteOfHash(hashOfFactorySettings(id, section))).toEqual({
          factoryId: id,
          page: 'settings',
          settingsSection: section,
        });
      }
    }
  });

  it("opens a factory's definition for no page, or one this build does not have", () => {
    for (const hash of [
      '#/factories/f-1',
      '#/factories/f-1/',
      '#/factories/f-1/runs',
      '#/factories/f-1/sessions',
      '#/factories/f-1/Session',
    ]) {
      expect(factoryRouteOfHash(hash), hash).toEqual({ factoryId: 'f-1', page: 'definition' });
    }
  });

  it('reads known settings subsections and falls back to general for unknown or omitted ones', () => {
    expect(factoryRouteOfHash('#/factories/f-1/settings/mcps?tab=1')).toEqual({
      factoryId: 'f-1',
      page: 'settings',
      settingsSection: 'mcps',
    });
    expect(factoryRouteOfHash('#/factories/f-1/settings/slack')).toEqual({
      factoryId: 'f-1',
      page: 'settings',
      settingsSection: 'slack',
    });
    for (const hash of [
      '#/factories/f-1/settings',
      '#/factories/f-1/settings/',
      '#/factories/f-1/settings/unknown',
      '#/factories/f-1/settings/Slack',
      '#/factories/f-1/settings?tab=team',
    ]) {
      const route = factoryRouteOfHash(hash);
      expect(route, hash).toEqual({ factoryId: 'f-1', page: 'settings' });
      expect(factorySettingsSectionOf(route?.settingsSection), hash).toBe('general');
    }
    expect(factorySettingsSectionOf('mcps')).toBe('mcps');
    expect(factorySettingsSectionOf('slack')).toBe('slack');
    expect(factorySettingsSectionOf('repositories')).toBe('general');
    expect(factorySettingsSectionOf(undefined)).toBe('general');
  });

  it('ignores what follows session pages, and reads an automation slug on automations', () => {
    expect(factoryRouteOfHash('#/factories/f-1/session/')).toEqual({
      factoryId: 'f-1',
      page: 'session',
    });
    expect(factoryRouteOfHash('#/factories/f-1/automations/')).toEqual({
      factoryId: 'f-1',
      page: 'automations',
    });
    expect(factoryRouteOfHash('#/factories/f-1/automations/review-pr?tab=edit')).toEqual({
      factoryId: 'f-1',
      page: 'automations',
      automation: 'review-pr',
    });
    expect(factoryRouteOfHash('#/factories/a%20b%2Fc/session?x=1')).toEqual({
      factoryId: 'a b/c',
      page: 'session',
    });
  });

  it('names none for #/factories alone, or an id it cannot read: that is the Factories page', () => {
    for (const hash of ['#/factories', '#/factories/', '#/factories?x', '#/factories/%E0']) {
      expect(factoryRouteOfHash(hash), hash).toBeNull();
      expect(sectionIdOfHash(hash), hash).toBe(FACTORIES_ID);
    }
  });

  it('is none outside the factories', () => {
    for (const hash of ['', '#/overview', '#/settings/teams', '#/factoriesx', '#/teams/f-1']) {
      expect(factoryRouteOfHash(hash), hash).toBeNull();
    }
  });

  it('names the factories where a section would be, so a factory page is never a section', () => {
    expect(sectionIdOfHash(hashOfFactoryPage('f-1'))).toBe(FACTORIES_ID);
  });
});

describe("a factory's tile", () => {
  it('wears one of the colours, the same for its id every time', () => {
    const hue = factoryHue('f-1');
    expect(FACTORY_HUES).toContain(hue);
    expect(factoryHue('f-1')).toBe(hue);
  });

  it('spreads factories across the colours', () => {
    const ids = Array.from({ length: 60 }, (_, index) => `factory-${index}`);
    expect(new Set(ids.map(factoryHue)).size).toBeGreaterThan(5);
  });
});
