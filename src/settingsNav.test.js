import fs from 'fs';
import path from 'path';
import { SETTINGS_GROUPS, allSections, findSection, visibleSections } from './settingsNav';

const officerSource = fs.readFileSync(path.join(__dirname, 'officer-roster-view-supabase.jsx'), 'utf8');
const panelIds = [...officerSource.matchAll(/<SettingsPanel id="([^"]+)"/g)].map(m => m[1]);

describe('settings map', () => {
  test('section ids are unique', () => {
    const ids = allSections().map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('every settings page has content in the Settings tab', () => {
    allSections().forEach(s => expect(panelIds).toContain(s.id));
  });

  test('every panel in the Settings tab is listed, so none is unreachable', () => {
    const listed = new Set(allSections().map(s => s.id));
    panelIds.forEach(id => expect(listed.has(id)).toBe(true));
  });

  test('no settings section is left in a collapsible group', () => {
    const start = officerSource.indexOf("if (activeTab === 'settings')");
    const settingsSource = officerSource.slice(start);
    expect(settingsSource).not.toMatch(/<CollapsibleSection/);
  });

  test('Pay variations shows its setup and its report on one page', () => {
    expect(panelIds.filter(id => id === 'pay-variations')).toHaveLength(2);
  });

  test('findSection gives the group title', () => {
    expect(findSection('jobs')).toMatchObject({ title: 'Jobs (Planner)', groupTitle: 'Work to roster' });
    expect(findSection('nope')).toBeNull();
  });
});

describe('visibleSections', () => {
  test('rule violations only for ED departments', () => {
    const ids = (cond) => allSections(visibleSections(cond)).map(s => s.id);
    expect(ids({})).not.toContain('rule-violations');
    expect(ids({ edRules: true })).toContain('rule-violations');
  });

  test('search matches title, description and keywords, every word', () => {
    const ids = (q) => allSections(visibleSections({}, q)).map(s => s.id);
    expect(ids('on call')).toContain('duty-types');
    expect(ids('invite')).toEqual(['staff-accounts']);
    expect(ids('export')).toContain('excel-export');
    expect(ids('zzzz')).toEqual([]);
  });

  test('no search keeps every group in order', () => {
    expect(visibleSections({ edRules: true }).map(g => g.id)).toEqual(SETTINGS_GROUPS.map(g => g.id));
  });
});
