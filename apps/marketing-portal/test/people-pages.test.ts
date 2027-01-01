import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { ApiError } from '../lib/api';

// The pages sit inside Shell (sign-in, menu). Here Shell only gives the hooks a fake API and passes children through.
jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok' }) }));

import { LoadState, NotFoundPanel, StateBadge, Tabs } from '../components/people/parts';
import { AddPersonForm, PeopleEmpty, peopleColumns } from '../components/people/PeopleList';
import DataTable from '../components/DataTable';
import { AddressRow, PhoneTab, PostalRow, PostalTab, RelationshipRow, RosterList } from '../components/people/PersonTabs';
import { SeasonForm, SeasonRow } from '../components/people/SeasonsPage';
import { TeamRows } from '../components/people/TeamsPage';
import { CopySummary, RosterRows } from '../components/people/TeamView';
import { ItemEditor, PreviewBox } from '../components/people/GroupsPage';
import { Counts, DuplicateCard, IssueList, decisionsFrom } from '../components/people/ImportPage';
import { DOWN_TEXT, PHONE_NOTE, type PersonDetail, type PostalAddress, type Address, type Person, type Relationship } from '../lib/people-api';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const ID = '11111111-2222-3333-4444-555555555555';
const person: Person = { id: ID, first_name: 'Joey', last_name: 'Doe', aka: [], birth_year: 2014, is_player: true, status: 'active', merged_into_id: null, channel_mode: 'all', source: 'manual', notes: null, created_by: 'a', created_at: '2026-01-01T00:00:00Z', updated_by: null, updated_at: '2026-01-01T00:00:00Z' };

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['people/page', '../app/people/page', 'Loading people'],
    ['people/view', '../app/people/view/page', 'Loading this person'],
    ['people/seasons', '../app/people/seasons/page', 'Loading seasons'],
    ['people/teams', '../app/people/teams/page', 'Loading teams'],
    ['people/teams/view', '../app/people/teams/view/page', 'Loading this team'],
    ['people/groups', '../app/people/groups/page', 'Loading groups'],
    ['people/import', '../app/people/import/page', 'Choose a CSV file'],
  ];
  it.each(pages)('%s renders its page with a heading, a Copy link button and a wait notice', (_n, path, text) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toMatch(/<h1[^>]*>/);
    expect(out).toContain('Copy link');
    expect(out).toContain(text);
    expect(out).not.toMatch(/max-w-|mx-auto/);
  });
});

describe('not deployed, not found, errors', () => {
  it('says the mail service is not switched on, with Try again, when the API does not answer', () => {
    for (const e of [new ApiError('No connection', 0, 'NETWORK'), new ApiError('Not Found (404)', 404)]) {
      const out = html(createElement(LoadState, { busy: false, error: e, onRetry: () => {}, message: 'Loading' }));
      expect(out).toContain(DOWN_TEXT);
      expect(out).toContain('Try again');
    }
  });
  it('shows another failure with its reason and Try again', () => {
    const out = html(createElement(LoadState, { busy: false, error: new ApiError('Your account does not have access to this.', 403), onRetry: () => {}, message: 'Loading' }));
    expect(out).toContain('does not have access');
    expect(out).toContain('Try again');
    expect(out).not.toContain(DOWN_TEXT);
  });
  it('shows a spinner message while loading', () => {
    const out = html(createElement(LoadState, { busy: true, error: null, onRetry: () => {}, message: 'Loading people' }));
    expect(out).toContain('Loading people');
    expect(out).toContain('animate-spin');
  });
  it('has a not found screen that keeps the id visible and copyable and links back', () => {
    const out = html(createElement(NotFoundPanel, { what: 'person', id: ID, backHref: '/people/', backLabel: 'Back to People' }));
    expect(out).toContain('We could not find this person');
    expect(out).toContain(`Copy person ID ${ID}`);
    expect(out).toContain('href="/people/"');
    expect(out).toContain('role="alert"');
  });
});

describe('people list', () => {
  const row = { id: ID, first_name: 'Joey', last_name: 'Doe', birth_year: 2014, birth_date: null, gender: null, is_player: true, status: 'active', created_at: '2026-12-17T00:00:00Z', source: 'csv',
    is_parent: false, is_coach: false, is_manager: false, opted_out: true, possible_duplicate: true, recently_imported: false, email: 'joey@example.org', phone: null, teams: 'U13 Blue', gotsport_ids: '555' };
  const table = (data: any[], hidden: string[] = []) => html(createElement(DataTable as any, {
    label: 'People', data, columns: peopleColumns(2027), getRowId: (r: any) => r.id, rowHref: (r: any) => `/people/view/?id=${r.id}`,
    sort: { id: 'name', desc: false }, onSort: () => {}, hidden, onHidden: () => {}, page: 0, onPage: () => {}, total: data.length, empty: createElement('p', null, 'empty'),
  }));
  it('shows the ID with a copy button, a link to the person, the age group and the flags', () => {
    const out = table([row]);
    expect(out).toContain('Doe, Joey');
    expect(out).toContain(`/people/view/?id=${ID}`);
    expect(out).toContain(`Copy Person ID ${ID}`);
    expect(out).toContain('U13');
    expect(out).toContain('Possible duplicate');
    expect(out).toContain('Opted out');
    expect(out).toContain('aria-sort="ascending"');
  });
  it('leaves a hidden column out, and has a column chooser and a row count', () => {
    const out = table([row], ['email']);
    expect(out).not.toContain('joey@example.org');
    expect(out).toContain('Columns');
    expect(out).toContain('Rows 1 to 1 of 1');
  });
  it('has an empty message for no people, and another when filters hide everyone', () => {
    expect(html(createElement(PeopleEmpty, { filtered: false, onClear: () => {} }))).toContain('No people yet');
    const f = html(createElement(PeopleEmpty, { filtered: true, onClear: () => {} }));
    expect(f).toContain('Nobody matches');
    expect(f).toContain('Clear all filters');
  });
  it('has an add form with a disabled button until the names are filled', () => {
    const out = html(createElement(AddPersonForm, { onCreate: () => {}, busy: false, error: null }));
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*Add person/);
    expect(out).not.toMatch(/age restriction|under 1[38]/i);
  });
});

describe('contact fields', () => {
  const detail = (o: Partial<PersonDetail>): PersonDetail => ({ ...person, addresses: [], phones: [], postal_addresses: [], relationships: { as_player: [], as_contact: [] }, recipients: [], ...o });
  const phone: Address = { id: 'ph1', person_id: ID, contact_point_id: 'cp', label: 'mobile', priority: 100, is_primary: false, added_by: null, added_at: '', removed_at: null, removed_reason: null, address: '(406) 555-0123', verified_at: null, state: 'unverified', shared: false, shared_with_count: 0 };
  const postal: PostalAddress = { id: 'pa1', person_id: ID, kind: 'home', line1: '12 Main St', line2: 'Apt 4', city: 'Kalispell', region: 'MT', postal_code: '59901', country: 'US', created_by: null, created_at: '', updated_by: null, updated_at: '', removed_at: null, removed_reason: null };
  const api = {} as never;
  it('the add form asks for optional gender, email and phone, and says texts are not enabled', () => {
    const out = html(createElement(AddPersonForm, { onCreate: () => {}, busy: false, error: null }));
    for (const t of ['Gender (optional)', 'Not recorded', 'Female', 'Male', 'Email (optional)', 'Phone (optional)', PHONE_NOTE]) expect(out).toContain(t);
    expect(out).not.toMatch(/non-binary|prefer not/i);
  });
  it('the Phone tab lists numbers with an ID chip and Remove, and says texting is off', () => {
    const out = html(createElement(PhoneTab, { person: detail({ phones: [phone] }), api, onChanged: () => {} }));
    expect(out).toContain('(406) 555-0123');
    expect(out).toContain('Copy Phone link ID ph1');
    expect(out).toContain('Remove');
    expect(out).toContain(PHONE_NOTE);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*Add phone/);
  });
  it('the Postal tab shows the address on one line with an ID chip, Edit and Remove', () => {
    expect(html(createElement(PostalRow, { a: postal, onEdit: () => {}, onRemove: () => {} }))).toContain('12 Main St, Apt 4, Kalispell, MT 59901');
    const out = html(createElement(PostalTab, { person: detail({ postal_addresses: [postal] }), api, onChanged: () => {} }));
    expect(out).toContain('Copy Postal address ID pa1');
    expect(out).toContain('never used to send email');
    expect(out).toContain('>Edit<');
    expect(out).toContain('ZIP code');
  });
  it('the Details tab has a gender select with only Not recorded, Female and Male', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DetailsTab } = require('../components/people/PersonTabs');
    const out = html(createElement(DetailsTab, { person: detail({ gender: 'male' }), api, onChanged: () => {} }));
    expect(out).toContain('Gender (optional)');
    expect(out).toMatch(/<option value="male" selected="">Male<\/option>/);
    expect(out).not.toMatch(/non-binary|other<\/option>/i);
  });
});

describe('person tabs', () => {
  const addr = (o: Partial<Address>): Address => ({ id: 'ad1', person_id: ID, contact_point_id: 'cp', label: 'home', priority: 1, is_primary: true, added_by: null, added_at: '', removed_at: null, removed_reason: null, address: 'john@example.test', verified_at: null, state: 'unverified', shared: false, shared_with_count: 0, ...o });
  it('lists the tabs and marks the open one', () => {
    const out = html(createElement(Tabs, { tab: 'emails', onTab: () => {} }));
    for (const l of ['Details', 'Emails', 'Phone', 'Postal addresses', 'Relationships', 'Who gets email', 'Roster history', 'Audit']) expect(out).toContain(l);
    expect(out.match(/aria-selected="true"/g)).toHaveLength(1);
  });
  it('shows a state badge and the shared flag on an address', () => {
    const out = html(createElement(AddressRow, { a: addr({ state: 'opted_out', shared: true, shared_with_count: 2 }), onRemove: () => {} }));
    expect(out).toContain('Opted out');
    expect(out).toContain('Shared with 2 other people');
    expect(out).toContain('Remove');
    expect(html(createElement(StateBadge, { state: 'bounced' }))).toContain('Bounced');
  });
  it('shows a relationship with dates, who set it and an End button only while it is open', () => {
    const r: Relationship = { id: 'r1', player_id: ID, contact_id: 'c1', relation: 'parent', relation_note: null, started_on: '2026-01-02', ended_on: null, end_reason: null, set_by: 'staff', set_at: '2026-01-02T10:00:00Z', ended_by: null, source: 'csv' };
    const open = html(createElement(RelationshipRow, { r, otherId: 'c1', otherName: 'John Doe', mine: 'player', onEnd: () => {} }));
    expect(open).toContain('Parent');
    expect(open).toContain('Current');
    expect(open).toContain('Set by staff');
    expect(open).toContain('>End<');
    const ended = html(createElement(RelationshipRow, { r: { ...r, ended_on: '2026-03-01', end_reason: 'changed' }, otherId: 'c1', otherName: 'John Doe', mine: 'player', onEnd: () => {} }));
    expect(ended).toContain('Ended');
    expect(ended).not.toContain('>End<');
  });
  it('shows roster history with a team link', () => {
    const out = html(createElement(RosterList, { rows: [{ id: 'm1', season_id: 's', team_id: 't1', person_id: ID, role: 'player', started_on: '2026-03-01', ended_on: null, note: null, team_name: 'U12 Blue', season_name: 'Spring 2026' }] }));
    expect(out).toContain('/people/teams/view/?id=t1');
    expect(out).toContain('Spring 2026');
    expect(out).toContain('to now');
  });
});

describe('seasons and teams', () => {
  it('marks the season that contains today', () => {
    const s = { id: 's1', name: 'Spring 2026', starts_on: '2026-03-01', ends_on: '2026-06-30' };
    expect(html(createElement(SeasonRow, { s, today: '2026-04-01', onEdit: () => {} }))).toContain('Now');
    expect(html(createElement(SeasonRow, { s, today: '2026-08-01', onEdit: () => {} }))).not.toContain('>Now<');
    expect(html(createElement(SeasonRow, { s, today: '2026-04-01', onEdit: () => {} }))).toContain('Copy Season ID s1');
  });
  it('refuses an end date before the start date', () => {
    const s = { id: 's1', name: 'X', starts_on: '2026-06-30', ends_on: '2026-03-01' };
    const out = html(createElement(SeasonForm, { initial: s, busy: false, error: null, onSave: () => {} }));
    expect(out).toContain('cannot be before');
    expect(out).toMatch(/<button[^>]*disabled=""/);
  });
  it('lists teams with age group, season name and an ID', () => {
    const out = html(createElement(TeamRows, { teams: [{ id: 't1', season_id: 's1', name: 'U12 Blue', age_group: 'U12', status: 'archived', carried_from_team_id: null }], seasons: [{ id: 's1', name: 'Spring 2026', starts_on: '', ends_on: '' }] }));
    expect(out).toContain('U12 Blue');
    expect(out).toContain('Spring 2026');
    expect(out).toContain('Archived');
    expect(out).toContain('Copy Team ID t1');
  });
  it('explains who a roster copy would take and who it skips, with reasons', () => {
    const out = html(createElement(CopySummary, { names: { p9: 'Jamie Roe' }, result: { dry_run: true, as_of: '2026-06-30', started_on: '2026-09-01', data: [], skipped: [{ person_id: 'p9', role: 'player', reason: 'ROSTER_ALREADY_OPEN' }] } }));
    expect(out).toContain('nothing was changed yet');
    expect(out).toContain('Jamie Roe');
    expect(out).toContain('Already on the team');
    expect(out).toContain('2026-09-01');
  });
  it('shows End today only for open roster rows', () => {
    const row = { id: 'm1', season_id: 's', team_id: 't', person_id: 'p1', role: 'coach', started_on: '2026-03-01', ended_on: null, note: null, first_name: 'Jane', last_name: 'Roe' };
    expect(html(createElement(RosterRows, { rows: [row], onEnd: () => {}, busyId: null }))).toContain('End today');
    expect(html(createElement(RosterRows, { rows: [{ ...row, ended_on: '2026-04-01' }], onEnd: () => {}, busyId: null }))).not.toContain('End today');
  });
});

describe('groups and import', () => {
  it('warns when an audience is empty and lists counts', () => {
    const p = { counts: { subjects: 0, addresses_to_mail: 0 }, empty: true, warnings: ['EMPTY_AUDIENCE'], suppression_checked: false, as_of: '2026-07-01', sample: [], no_reachable_address: { total: 2 }, only_suppressed: { total: 0 }, no_birth_year: { total: 0 } };
    const out = html(createElement(PreviewBox, { p: p as never }));
    expect(out).toContain('Nobody would get mail');
    expect(out).toContain('Addresses to mail');
    expect(out).toContain('2 people have no address');
    expect(out).toContain('not checked');
  });
  it('turns duplicate choices into API decisions', () => {
    expect(decisionsFrom({ 2: 'new', 3: 'clear', 4: 'merge:abc', 5: 'row:2' })).toEqual([
      { row_no: 2, action: 'new' }, { row_no: 3, action: 'clear' }, { row_no: 4, action: 'merge', person_id: 'abc' }, { row_no: 5, action: 'merge', merge_row: 2 },
    ]);
  });
  it('shows each duplicate with a choice per match, a new person and skip', () => {
    const d = { row_no: 7, ref: 'r', name: 'Joey Doe', candidates: [{ kind: 'existing' as const, person_id: 'p1', name: 'Joey Doe', birth_year: 2014, reason: 'same_name' as const }] };
    const out = html(createElement(DuplicateCard, { d, choice: 'new', onChoose: () => {} }));
    expect(out).toContain('Row 7');
    expect(out).toContain('Same person as Joey Doe (born 2014)');
    expect(out).toContain('A new person');
    expect(out).toContain('Skip this row');
    expect(out.match(/type="radio"/g)).toHaveLength(3);
  });
  it('lists row problems and prints the counts', () => {
    const out = html(createElement(IssueList, { rows: [{ row_no: 4, name: 'X', status: 'error', errors: [{ code: 'FORMULA_CELL', message: 'Cell starts with =' }], warnings: [] }] }));
    expect(out).toContain('Row 4');
    expect(out).toContain('Cell starts with =');
    expect(html(createElement(Counts, { counts: { people_created: 3 } }))).toContain('New people');
  });
});

describe('owner rules, checked in the source', () => {
  const root = join(__dirname, '..');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []; });
  const src = [...files(join(root, 'components/people')), ...files(join(root, 'app/people')), ...files(join(root, 'app/mail')), join(root, 'lib/people-api.ts')];
  it('has no max width and no consent or age wording anywhere in the People area', () => {
    for (const f of src) {
      const t = readFileSync(f, 'utf8');
      expect(t).not.toMatch(/\bmax-w-/);
      expect(t).not.toMatch(/\bmx-auto\b/);
      expect(t).not.toMatch(/consent|under 1[38]\b|age restriction|COPPA|minors?\b/i);
    }
  });
  it('gives every raw button a 44 px height', () => {
    for (const f of src.filter((x) => x.endsWith('.tsx'))) {
      const t = readFileSync(f, 'utf8');
      for (const m of t.matchAll(/<button\b(?:=>|[^>])*>/g)) {
        expect(`${f}: ${m[0]}`).toMatch(/min-h-11|secondary|primary|\$\{field\}|className=\{tab|className=\{`min-h-11/);
      }
    }
  });
  it('every page file uses Shell', () => {
    for (const f of src.filter((x) => /app[\\/].*page\.tsx$/.test(x))) expect(readFileSync(f, 'utf8')).toContain('<Shell>');
  });
});

describe('ItemEditor', () => {
  const g = { id: ID, name: 'Test', description: null, deliver_to: 'contacts' as const, archived: false };
  const props = { kind: 'group' as const, save: async () => ({}), onChanged: () => {} };
  it('offers every Send to option (values the mail service accepts), Save off until a change, Archive and Delete', () => {
    const out = html(createElement(ItemEditor, { ...props, item: g, remove: async () => ({}) }));
    for (const l of ['The adults (parents and guardians)', 'The players themselves', 'Both']) expect(out).toContain(l);
    for (const v of ['contacts', 'subjects', 'both']) expect(out).toContain(`value="${v}"`);
    expect(out).not.toContain('value="players"');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*<span[^>]*>Save changes/);
    expect(out).toContain('>Archive<');
    expect(out).toContain('Delete…');
  });
  it('an archived item offers Unarchive; a segment has no Delete', () => {
    const out = html(createElement(ItemEditor, { ...props, kind: 'segment', item: { ...g, archived: true } as any }));
    expect(out).toContain('Unarchive');
    expect(out).not.toContain('Delete…');
  });
});
