import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Site-wide rules kept by grep: buttons come from components/ui.tsx. Reels, beat and InfoIcon files are still on their own plan. */
const ROOT = join(__dirname, '..', 'components');
const SKIP = /^(Reel|SlideshowTimeline|MusicPicker|InfoIcon|ui\.tsx)|^beat\//;

function files(dir: string, base = ''): string[] {
  return readdirSync(dir).flatMap((f) => {
    const full = join(dir, f);
    const rel = base ? `${base}/${f}` : f;
    return statSync(full).isDirectory() ? files(full, rel) : /\.tsx$/.test(f) ? [rel] : [];
  });
}

describe('site-wide button rules', () => {
  const list = files(ROOT).filter((f) => !SKIP.test(f));
  it('scans some files', () => expect(list.length).toBeGreaterThan(40));
  it('no local btn/primary class-string copies', () => {
    const bad = list.filter((f) => /^const (btn|primary|secondary) = '/m.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(bad).toEqual([]);
  });
});

describe('slow buttons show a spinner', () => {
  const list = files(ROOT).filter((f) => !SKIP.test(f));
  it("no button only swaps its label to 'Working…'", () => {
    const bad = list.filter((f) => /\? 'Working…'/.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(bad).toEqual([]);
  });
  it('no red-700 button class copies outside ui.tsx for the delete buttons we moved', () => {
    const moved = ['FacesPage.tsx', 'BulkConfirm.tsx', 'PostHistory.tsx', 'objective/ItemPostNow.tsx'];
    const bad = moved.filter((f) => /bg-red-700 px-4/.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(bad).toEqual([]);
  });
});

describe('no bare Loading text', () => {
  it('moved files use Wait or PageLoading', () => {
    const moved = ['today/Today.tsx', 'AddToCollection.tsx', 'objective/ItemsTab.tsx', 'objective/NewObjective.tsx', 'objective/SignupsTab.tsx', 'objective/HistoryList.tsx', 'objective/ReelSection.tsx', 'objective/ResultsTab.tsx', 'objective/PhotoPicker.tsx', 'PostImages.tsx', 'PostPhoto.tsx', 'ActivityList.tsx'];
    const bad = moved.filter((f) => />Loading…</.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(bad).toEqual([]);
  });
});
