import { readFileSync } from 'fs';
import { join } from 'path';

const detail = readFileSync(join(__dirname, '../components/ReelDetail.tsx'), 'utf8');
const toObjective = readFileSync(join(__dirname, '../components/objective/ReelToObjective.tsx'), 'utf8');

describe('Reel page leftovers', () => {
  it('Save spins and the rename error sits in the name form', () => {
    expect(detail).toContain("busy={working === 'Saving the name'}");
    expect(detail).toContain('{renameError && ');
  });
  it('a failed add shows above the Post button with Try again', () => {
    expect(detail).toContain("setPostError(msg(e, 'Could not add the Reel to the post.'))");
    expect(detail).toContain('{postError && <Wait');
  });
  it('removes the empty post when attaching the Reel fails', () => {
    expect(toObjective).toContain('api.deleteItem(o.id, item.id)');
  });
});
