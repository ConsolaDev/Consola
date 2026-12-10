import { describe, expect, it } from 'vitest';
import type { FactoryFile } from './factories';
import { applyAutomationDraftToFiles, readFactoryAutomations } from './factoryAutomations';
import {
  draftFromReadyTemplate,
  matchingReadyTemplates,
  READY_AUTOMATION_TEMPLATES,
  TEMPLATE_CATEGORIES,
} from './factoryAutomationTemplates';

const FACTORY_YML: FactoryFile = {
  path: 'factory.yml',
  content: 'version: 2\nname: Catalog Portal\nalias: catalog-portal\n',
};

describe('ready automation templates', () => {
  it('have unique ids and slugs, and every template validates cleanly with a live GitHub PR trigger', () => {
    const ids = new Set<string>();
    const slugs = new Set<string>();

    for (const template of READY_AUTOMATION_TEMPLATES) {
      expect(ids.has(template.id), template.id).toBe(false);
      expect(slugs.has(template.slug), template.slug).toBe(false);
      ids.add(template.id);
      slugs.add(template.slug);
      expect(TEMPLATE_CATEGORIES).toContain(template.category);

      const draft = draftFromReadyTemplate(template, new Set());
      expect(draft.enabled).toBe(false);
      expect(draft.name).toBe(template.slug);

      const saved = applyAutomationDraftToFiles([FACTORY_YML], {
        originalName: null,
        draft,
        scaffoldOrchestrator: true,
      });
      expect(saved.issues, template.id).toEqual([]);

      const snapshot = readFactoryAutomations(saved.files);
      expect(snapshot.allIssues, template.id).toEqual([]);
      expect(snapshot.automations).toHaveLength(1);
      expect(snapshot.automations[0]?.hasLiveTrigger, template.id).toBe(true);
      expect(snapshot.automations[0]?.enabled, template.id).toBe(false);
    }
  });

  it('picks a fresh slug when the default slug already exists in the factory', () => {
    const first = READY_AUTOMATION_TEMPLATES[0];
    expect(first).toBeDefined();
    if (!first) return;
    const draft = draftFromReadyTemplate(first, new Set([first.slug]));
    expect(draft.name).toBe(`${first.slug}-2`);
  });

  it('filters ready templates by category and query', () => {
    const security = matchingReadyTemplates('Security', '');
    expect(security.length).toBeGreaterThan(0);
    expect(security.every((item) => item.category === 'Security')).toBe(true);

    const byQuery = matchingReadyTemplates('all', 'changelog');
    expect(byQuery.map((item) => item.id)).toContain('release-notes-on-merge');
  });
});
