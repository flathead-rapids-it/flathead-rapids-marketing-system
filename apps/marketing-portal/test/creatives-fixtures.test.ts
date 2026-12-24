import { readFileSync } from 'fs';
import { join } from 'path';
import { SLOTS as PKG, slotConfidence } from '../../../packages/ad-specs/src/index';
import { CONTRACT_MASTERS, CONTRACT_URL, CONTRACT_VARIANTS } from '../components/creatives/fixtures';
import { createFixtureSource } from '../components/creatives/source';
import { SLOTS } from '../components/creatives/slots';
import { anyBusy } from '../components/creatives/model';

const contract = JSON.parse(readFileSync(join(__dirname, '../../../services/06-asset-studio/openapi/creatives.fixtures.json'), 'utf8'));

describe('fixtures match the V1 contract file', () => {
  it('masters, variants and links are the same', () => {
    expect(CONTRACT_MASTERS).toEqual(contract.masters);
    expect(CONTRACT_VARIANTS).toEqual(contract.variants);
    expect(CONTRACT_URL).toEqual(contract.variant_url_example);
  });
});

describe('slot list matches @frys/ad-specs', () => {
  it('has the same slots with the same label, size, ratio and safe boxes', () => {
    expect(SLOTS.map((s) => s.id)).toEqual(PKG.map((s) => s.id));
    for (const p of PKG) {
      const s = SLOTS.find((x) => x.id === p.id)!;
      expect({ channel: s.channel, kind: s.kind, label: s.label, w: s.w, h: s.h, ratio: s.ratio, safe: s.safe, exportOnly: !!s.exportOnly, limitedSupply: !!s.limitedSupply, unverified: !!s.unverified }).toEqual({
        channel: p.channel, kind: p.kind, label: p.label, w: p.size.w, h: p.size.h, ratio: [p.ratio.w, p.ratio.h], safe: p.safe_zones.map((z) => z.box), exportOnly: !!p.export_only, limitedSupply: !!p.limited_supply, unverified: slotConfidence(p) === 'unverified',
      });
    }
  });
});

describe('fixture source', () => {
  const A = CONTRACT_MASTERS.reel_clear.id;
  const P = CONTRACT_MASTERS.photo_consent_unknown.id;

  it('says null for a creative that is not there', async () => {
    expect(await createFixtureSource().get('nope')).toBeNull();
  });
  it('makes a size: rendering first, then valid when the pretend render is over', async () => {
    let t = 1_000;
    const src = createFixtureSource(() => t);
    const [row] = await src.make(A, ['meta.feed.video_1x1', 'meta.ig_feed.video_4x5']);
    expect(row.status).toBe('rendering');
    expect(anyBusy((await src.get(A))!.variants)).toBe(true);
    t += 10_000;
    const d = (await src.get(A))!;
    expect(anyBusy(d.variants)).toBe(false);
    const made = d.variants.filter((v) => ['meta.feed.video_1x1', 'meta.ig_feed.video_4x5'].includes(v.slot_id));
    // The 1:1 Facebook/Instagram feed slot has unverified rules, the 4:5 one is verified.
    expect(made.find((v) => v.slot_id === 'meta.feed.video_1x1')!.status).toBe('valid_unverified');
    expect(made.find((v) => v.slot_id === 'meta.ig_feed.video_4x5')!.status).toBe('valid');
  });
  it('blocks a new size when consent is not clear, as the route does', async () => {
    const [row] = await createFixtureSource().make(P, ['google.dg.image_1x1']);
    expect(row.status).toBe('blocked');
    expect(row.blocked_reason).toBe('consent_unknown');
  });
  it('saving the focus box bumps the picture version and marks made sizes out of date', async () => {
    const src = createFixtureSource();
    const m = await src.saveFocal(A, { box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, source: 'manual' });
    expect(m.media_version).toBe(CONTRACT_MASTERS.reel_clear.media_version + 1);
    const d = (await src.get(A))!;
    expect(d.variants.every((v) => v.stale_reason)).toBe(true);
  });
  it('plays music for a Reel master and none for a photo', async () => {
    const src = createFixtureSource();
    expect((await src.music(CONTRACT_MASTERS.reel_clear))?.url).toBeTruthy();
    expect(await src.music(CONTRACT_MASTERS.photo_consent_unknown)).toBeNull();
  });
});
