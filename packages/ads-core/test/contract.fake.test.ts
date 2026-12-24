import { FakeAdsAdapter } from '../src/index';
import { runAdsAdapterContract, samplePlan, sampleGeo, sampleVariant, HOME_RADIUS, FLATHEAD_CITY, EXCLUDE_ZIP, MT_REGION } from '../src/testkit/index';

// The kit proves itself on the fake: plain adapter, and a Meta-like one with radius fan-out.
runAdsAdapterContract('fake (plain)', {
  make: () => ({ adapter: new FakeAdsAdapter() }),
  plan: samplePlan(),
  addForeignActive: (a, acct) => (a as FakeAdsAdapter).addForeignActive(acct),
  upload: { variant: sampleVariant() },
});

runAdsAdapterContract('fake (radius fan-out)', {
  make: () => ({ adapter: new FakeAdsAdapter({ capabilities: { radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: true } } }) }),
  plan: samplePlan({
    geo: sampleGeo([HOME_RADIUS, { ...HOME_RADIUS, id: 'rule-radius-2', label: 'Second field', radius: { lat: 48.3, lng: -114.2, distance: 10, unit: 'mi' } }, FLATHEAD_CITY, EXCLUDE_ZIP]),
    budget: { kind: 'lifetime', amount_cents: 1001 },
    max_total_cents: 1001,
  }),
  replacementGeo: sampleGeo([MT_REGION]),
});

runAdsAdapterContract('fake (approximated dma, language)', {
  make: () => ({ adapter: new FakeAdsAdapter({ resolveFidelity: { region: 'approximated' }, capabilities: { geo: { ...new FakeAdsAdapter().capabilities.geo, region: { include: 'approximated', exclude: 'exact' } } } }) }),
  plan: samplePlan({ geo: sampleGeo([MT_REGION, EXCLUDE_ZIP], { languages: ['en'] }) }),
  replacementGeo: sampleGeo([FLATHEAD_CITY]),
});
