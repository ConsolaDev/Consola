import { describe, expect, it } from 'vitest';
import { NO_FILTERS, togglePhase } from './runFilters';
import {
  hashOfRun,
  hashOfRunsList,
  RUNS_SECTION_ID,
  runsHashOfOldSession,
  runsRouteOfHash,
} from './runsRoute';
import { sectionIdOfHash } from './sections';

describe('runsRouteOfHash', () => {
  it('is the list, unfiltered, at #/runs', () => {
    expect(runsRouteOfHash('#/runs')).toEqual({ kind: 'list', filters: NO_FILTERS });
    expect(runsRouteOfHash('#/runs/')).toEqual({ kind: 'list', filters: NO_FILTERS });
  });

  it('reads the list’s filters after ?', () => {
    expect(runsRouteOfHash('#/runs?phase=failed')).toEqual({
      kind: 'list',
      filters: { ...NO_FILTERS, phases: ['failed'] },
    });
  });

  it('is one run at #/runs/<id>', () => {
    expect(runsRouteOfHash('#/runs/run-42')).toEqual({ kind: 'run', runId: 'run-42' });
    expect(runsRouteOfHash('#/runs/run%2042/')).toEqual({ kind: 'run', runId: 'run 42' });
  });

  it('lets go of the place an older build kept after a run’s id', () => {
    expect(runsRouteOfHash('#/runs/run-1?view=file&step=build')).toEqual({
      kind: 'run',
      runId: 'run-1',
    });
    expect(runsRouteOfHash('#/runs/req-1?view=automations&run=child-2')).toEqual({
      kind: 'run',
      runId: 'req-1',
    });
  });

  it('is the list for an id it cannot read', () => {
    expect(runsRouteOfHash('#/runs/%E0%A4%A')).toEqual({ kind: 'list', filters: NO_FILTERS });
    expect(runsRouteOfHash('#/runs/a/b')).toEqual({ kind: 'list', filters: NO_FILTERS });
  });
});

describe('hashOfRunsList and hashOfRun', () => {
  it('round-trips the list and a run', () => {
    const filters = togglePhase(NO_FILTERS, 'needs-you');
    expect(hashOfRunsList(NO_FILTERS)).toBe('#/runs');
    expect(hashOfRunsList(filters)).toBe('#/runs?phase=needs-you');
    expect(runsRouteOfHash(hashOfRunsList(filters))).toEqual({ kind: 'list', filters });
    expect(hashOfRun('run-1')).toBe('#/runs/run-1');
    expect(runsRouteOfHash(hashOfRun('a/b c'))).toEqual({ kind: 'run', runId: 'a/b c' });
  });

  it('stays in the Runs section, whatever follows', () => {
    expect(sectionIdOfHash(hashOfRun('run-1'))).toBe(RUNS_SECTION_ID);
    expect(sectionIdOfHash(hashOfRunsList(togglePhase(NO_FILTERS, 'failed')))).toBe(
      RUNS_SECTION_ID,
    );
  });
});

describe('the addresses sessions had', () => {
  it('lead a session to its run, whatever follows it', () => {
    for (const hash of [
      '#/sessions/1a2b3c4d-5e6f',
      '#/sessions/1a2b3c4d-5e6f/',
      '#/sessions/1a2b3c4d-5e6f?x=1',
    ]) {
      expect(runsHashOfOldSession(hash), hash).toBe('#/runs/1a2b3c4d-5e6f');
    }
    expect(runsHashOfOldSession('#/sessions/a%2Fb%3Fc')).toBe('#/runs/a%2Fb%3Fc');
    // An id that starts as the form's is a session's all the same.
    expect(runsHashOfOldSession('#/sessions/newer')).toBe('#/runs/newer');
  });

  it('lead the list, the form and what cannot be read to the list of runs', () => {
    for (const hash of [
      '#/sessions',
      '#/sessions/',
      '#/sessions?x=1',
      '#/sessions/new',
      '#/sessions/new/',
      '#/sessions/new?x',
      '#/sessions/a/b',
      '#/sessions/%E0%A4%A',
    ]) {
      expect(runsHashOfOldSession(hash), hash).toBe('#/runs');
    }
  });

  it('are none for any other address, a sandbox link’s included', () => {
    for (const hash of [
      '',
      '#/runs',
      '#/runs/1',
      '#/sessionsx',
      '#/links/cs-1/3000',
      '#/overview',
    ]) {
      expect(runsHashOfOldSession(hash), hash).toBeNull();
    }
  });

  it('never lead to another old address', () => {
    for (const hash of ['#/sessions/1a2b', '#/sessions', '#/sessions/new']) {
      expect(runsHashOfOldSession(runsHashOfOldSession(hash) ?? '')).toBeNull();
    }
  });
});
