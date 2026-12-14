// POST /audience/preview: "who would get this mail?" Reads only, writes nothing. Counts, a sample, the skipped addresses
// with their reasons, and the players with no reachable address (data model v3, 5.4 step 6).
//
// Body: one of { segment_id } | { group_id } | { rule }, plus optional
//   deliver_to (default: the segment's or group's, else contacts), type (marketing | guaranteed, default marketing),
//   as_of (a day, default today), channels (default ["email"]), sample (1 to 100, default 20).
import { Router } from 'express';
import { staff } from '../../lib/auth.js';
import { DELIVER_TO, parseRule, resolveAudience, type DeliverTo, type Rule } from '../../lib/audience.js';
import { getSuppressions } from '../../lib/audience-suppression.js';
import { today } from '../../lib/clock.js';
import { getStore } from '../../lib/db.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { h } from '../../lib/http.js';
import { uuid } from '../../lib/ids.js';
import { bodyObject, date, int, oneOf, onlyKeys } from '../../lib/validate.js';

export const router = Router();

const LIST_CAP = 200; // lists in the answer are cut here; counts always show the full number

const cut = <T>(list: T[]) => ({ items: list.slice(0, LIST_CAP), total: list.length, truncated: list.length > LIST_CAP });

router.post('/audience/preview', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['segment_id', 'group_id', 'rule', 'deliver_to', 'type', 'as_of', 'channels', 'sample']);
  const sources = ['segment_id', 'group_id', 'rule'].filter((k) => b[k] != null);
  if (sources.length !== 1) throw badRequest('Send exactly one of segment_id, group_id or rule');
  let deliverTo: DeliverTo | undefined = oneOf(b.deliver_to, 'deliver_to', DELIVER_TO);
  const q = getStore();
  let rule: Rule;
  if (b.segment_id != null) {
    const seg = (await q.query('SELECT deliver_to, rule FROM mail_segments WHERE id = $1', [uuid(b.segment_id, 'segment_id')])).rows[0];
    if (!seg) throw notFound('Segment');
    rule = parseRule(seg.rule);
    deliverTo ??= seg.deliver_to;
  } else if (b.group_id != null) {
    const id = uuid(b.group_id, 'group_id');
    const g = (await q.query('SELECT deliver_to FROM mail_groups WHERE id = $1', [id])).rows[0];
    if (!g) throw notFound('Group');
    rule = { group_id: id };
    deliverTo ??= g.deliver_to;
  } else {
    rule = parseRule(b.rule);
  }
  const asOf = date(b.as_of, 'as_of');
  if (asOf) rule = { ...rule, as_of: asOf };
  const type = oneOf(b.type, 'type', ['marketing', 'guaranteed'] as const) ?? 'marketing';
  const channels = b.channels === undefined ? undefined : Array.isArray(b.channels) && b.channels.every((c) => typeof c === 'string') ? (b.channels as string[]) : (() => { throw badRequest('channels must be a list of text'); })();
  const sample = int(b.sample, 'sample', 1, 100) ?? 20;

  const r = await resolveAudience(q, { deliver_to: deliverTo ?? 'contacts', rule, type, channels, today: today() }, { suppressions: getSuppressions() });
  res.json({
    data: {
      as_of: r.as_of, deliver_to: r.deliver_to, type: r.type, channels: r.channels, seasons: r.seasons, off_season: r.off_season,
      suppression_checked: r.suppression_checked,
      counts: r.counts,
      sample: r.addresses.slice(0, sample).map((a) => ({
        channel: a.channel, address: a.address, address_norm: a.address_norm, first_name: a.first_name,
        player_first_names: a.players.map((p) => p.first_name),
      })),
      skipped: cut(r.skipped),
      no_reachable_address: cut(r.no_reachable_address),
      only_suppressed: cut(r.only_suppressed),
      no_birth_year: cut(r.no_birth_year),
      warnings: r.warnings,
      empty: r.empty,
    },
  });
}));
