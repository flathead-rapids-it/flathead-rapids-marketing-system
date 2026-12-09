import { readFileSync } from 'fs';
import { join } from 'path';
import { addToCollectionText, cleanCollectionName, collectionLabel, deleteCollectionText, findCollection, removeFromCollectionText } from '../lib/collections';
import { canSaveView, droppedNote, sanitizeViewQuery, viewLabel } from '../lib/views';
import { filtersFromSearch } from '../lib/library';

const C = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

describe('sanitizeViewQuery', () => {
  it('keeps the params the page knows', () => {
    expect(sanitizeViewQuery(`?tags=goal&sort=rating&dir=asc&collection=${C}`, true)).toEqual({ query: `tags=goal&sort=rating&dir=asc&collection=${C}`, dropped: [] });
  });
  it('drops unknown params and says which', () => {
    const r = sanitizeViewQuery('tags=goal&colour=red&zoom=2&colour=blue', true);
    expect(r).toEqual({ query: 'tags=goal', dropped: ['colour', 'zoom'] });
    expect(droppedNote(r.dropped)).toContain('2 settings');
    expect(droppedNote(['x'])).toContain('1 setting this');
    expect(droppedNote([])).toBeNull();
  });
  it('drops hidden for people who are not admins, keeps it for admins', () => {
    expect(sanitizeViewQuery('hidden=1&type=photo', false)).toEqual({ query: 'type=photo', dropped: ['hidden'] });
    expect(sanitizeViewQuery('hidden=1&type=photo', true).query).toBe('hidden=1&type=photo');
  });
  it('leaves out asset and view quietly', () => {
    expect(sanitizeViewQuery('asset=x&view=y&type=video', true)).toEqual({ query: 'type=video', dropped: [] });
  });
  it('what it returns loads as filters', () => {
    expect(filtersFromSearch(`?${sanitizeViewQuery('flag=pick&rating=4&bogus=1', true).query}`)).toMatchObject({ flag: 'pick', ratingMin: 4 });
  });
});

describe('view helpers', () => {
  it('labels a teammate\'s shared view with its owner', () => {
    expect(viewLabel({ name: 'Best', shared: true, mine: false, owner_name: 'Pat' })).toBe('Best (shared by Pat)');
    expect(viewLabel({ name: 'Best', shared: true, mine: true, owner_name: 'Pat' })).toBe('Best');
    expect(viewLabel({ name: 'Best', shared: true, mine: false, owner_name: null })).toBe('Best (shared by a teammate)');
  });
  it('will not save an empty view', () => {
    expect(canSaveView('')).toBe(false);
    expect(canSaveView('  ')).toBe(false);
    expect(canSaveView('type=photo')).toBe(true);
  });
});

describe('collection helpers', () => {
  const list = [{ id: C, name: 'Spring', count: 1234 }] as any;
  it('cleans names', () => {
    expect(cleanCollectionName('  Spring   2026 ')).toBe('Spring 2026');
    expect(cleanCollectionName('   ')).toBeNull();
    expect(cleanCollectionName('x'.repeat(81))).toBeNull();
  });
  it('finds and labels', () => {
    expect(findCollection(list, C)?.name).toBe('Spring');
    expect(findCollection(list, 'nope')).toBeNull();
    expect(collectionLabel(list[0])).toBe('Spring (1,234)');
  });
  it('words for the toast and the delete question', () => {
    expect(addToCollectionText(1, 'Spring')).toBe('Added 1 photo to "Spring".');
    expect(removeFromCollectionText(3, 'Spring')).toBe('Removed 3 photos from "Spring".');
    expect(deleteCollectionText({ name: 'Spring' })).toContain('The photos stay in the Library');
  });
});

describe('the parts are wired', () => {
  const read = (f: string) => readFileSync(join(__dirname, `../components/${f}.tsx`), 'utf8');
  it('views: ID chip, copy link, Not found, ?view= loads once and is dropped', () => {
    const v = read('LibraryViews');
    for (const s of ['<IdChip', '<CopyLink params={{ view: v.id }}', '<NotFound what="view"', "useQueryParam('view')", 'setViewParam(null)']) expect(v).toContain(s);
  });
  it('collections: ID chip, copy link and Not found for a bad ?collection=', () => {
    expect(read('CollectionPage')).toContain('<IdChip id={collection.id} label="Collection ID"');
    expect(read('CollectionPage')).toContain('<CopyLink params={{ collection: collection.id }}');
    expect(read('LibraryCollections')).toContain('<NotFound what="collection"');
  });
  it('the bulk bar can add to a collection, and remove while one is open', () => {
    expect(read('BulkBar')).toContain('<AddToCollection');
    expect(read('AddToCollection')).toContain('Remove from this collection');
    expect(read('Library')).toContain('collection={filters.collection}');
  });
  it('the page passes admin to views and the refresh key to collections', () => {
    expect(read('Library')).toContain('<LibraryViews query={viewQuery} admin={admin}');
    expect(read('Library')).toContain('refreshKey={version}');
  });
  it('44 px targets', () => {
    for (const f of ['LibraryViews', 'LibraryCollections', 'CollectionPage', 'AddToCollection']) expect(read(f)).toContain('min-h-11');
  });
});
