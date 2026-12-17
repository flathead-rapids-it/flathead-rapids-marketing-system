// What the merge screen shows for one person: everything that would move, in plain fields. Staff only (real names and contacts).
import type { Queryable } from '../db.js';

export async function profileOf(q: Queryable, id: string): Promise<any | null> {
  const p = (await q.query(
    `SELECT id, first_name, last_name, gender, to_char(birth_date, 'YYYY-MM-DD') AS birth_date, birth_year, is_player, status, merged_into_id, source, notes, aka, created_by, created_at FROM people WHERE id = $1`, [id])).rows[0];
  if (!p) return null;
  const links = (await q.query(
    `SELECT pc.id, pc.label, pc.is_primary, pc.removed_at, k.channel, k.address, k.address_norm FROM person_contact_points pc JOIN contact_points k ON k.id = pc.contact_point_id
      WHERE pc.person_id = $1 ORDER BY pc.removed_at NULLS FIRST, k.channel, k.address_norm`, [id])).rows;
  const sup = links.length ? (await q.query(`SELECT channel, address_norm, scope FROM mail_suppressions WHERE address_norm = ANY($1::text[])`, [links.map((l) => l.address_norm)])).rows : [];
  const optedOut = (l: any) => sup.filter((s) => s.channel === l.channel && s.address_norm === l.address_norm).map((s) => s.scope);
  const shape = (l: any) => ({ id: l.id, address: l.address, label: l.label, is_primary: l.is_primary, removed: !!l.removed_at, opted_out: optedOut(l) });
  const postal = (await q.query(
    `SELECT id, kind, line1, line2, city, region, postal_code, country, removed_at FROM person_postal_addresses WHERE person_id = $1 ORDER BY removed_at NULLS FIRST, created_at`, [id])).rows;
  const rels = (await q.query(
    `SELECT r.id, r.relation, r.player_id, r.contact_id, to_char(r.started_on, 'YYYY-MM-DD') AS started_on, to_char(r.ended_on, 'YYYY-MM-DD') AS ended_on,
            o.id AS other_id, o.first_name AS other_first, o.last_name AS other_last
       FROM person_relationships r JOIN people o ON o.id = CASE WHEN r.player_id = $1 THEN r.contact_id ELSE r.player_id END
      WHERE r.player_id = $1 OR r.contact_id = $1 ORDER BY r.ended_on NULLS FIRST, r.started_on`, [id])).rows;
  const roster = (await q.query(
    `SELECT m.id, m.role, to_char(m.started_on, 'YYYY-MM-DD') AS started_on, to_char(m.ended_on, 'YYYY-MM-DD') AS ended_on, t.id AS team_id, t.name AS team, s.name AS season
       FROM roster_memberships m JOIN teams t ON t.id = m.team_id LEFT JOIN seasons s ON s.id = m.season_id WHERE m.person_id = $1 ORDER BY m.ended_on NULLS FIRST, m.started_on`, [id])).rows;
  const gs = (await q.query(`SELECT id, kind, ext_id FROM gs_person_ids WHERE person_id = $1 ORDER BY kind, ext_id`, [id])).rows;
  const imports = (await q.query(
    `SELECT w.id, w.row_no, r.id AS run_id, r.kind, r.filename, r.uploaded_at FROM gs_import_rows w JOIN gs_import_runs r ON r.id = w.run_id WHERE w.person_id = $1 ORDER BY r.uploaded_at`, [id])).rows;
  return {
    id: p.id, first_name: p.first_name, last_name: p.last_name, gender: p.gender, birth_date: p.birth_date, birth_year: p.birth_year, is_player: p.is_player,
    status: p.status, merged_into_id: p.merged_into_id, source: p.source, created_by: p.created_by, created_at: p.created_at, notes: p.notes, aka: p.aka,
    emails: links.filter((l) => l.channel === 'email').map(shape),
    phones: links.filter((l) => l.channel === 'sms').map(shape),
    addresses: postal.map((a) => ({ id: a.id, text: [a.line1, a.line2, a.city, [a.region, a.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', '), removed: !!a.removed_at })),
    relationships: rels.map((r) => ({ id: r.id, relation: r.relation, this_is: r.player_id === id ? 'player' : 'contact', other_id: r.other_id, other_name: `${r.other_first} ${r.other_last}`, started_on: r.started_on, ended_on: r.ended_on })),
    teams: roster.map((m) => ({ id: m.id, team_id: m.team_id, team: m.team, season: m.season, role: m.role, started_on: m.started_on, ended_on: m.ended_on })),
    gotsport_ids: gs.map((g) => ({ id: g.id, kind: g.kind, ext_id: g.ext_id })),
    imports: imports.map((i) => ({ id: i.id, run_id: i.run_id, kind: i.kind, filename: i.filename, row_no: i.row_no, at: i.uploaded_at })),
  };
}
