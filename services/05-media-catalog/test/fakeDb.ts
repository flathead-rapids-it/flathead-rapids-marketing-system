// A small in-memory stand-in for the catalog tables, so route tests can check what was really stored.
// It understands only the statements src/tags.ts, src/activity.ts, routes/tags.ts, routes/bulk.ts and the PATCH route send.
let n = 0;
export const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

export interface FakeState {
  tags: any[];
  links: { asset_id: string; tag_id: string; source: string; created_by: string | null }[];
  assets: Map<string, any>;
  activity: any[];
  events: any[];
  /** asset ids a live campaign uses */
  blocked: Set<string>;
  sql: string[];
  /** Make the next INSERT INTO asset_activity fail. */
  failActivity: boolean;
}

export function newState(): FakeState {
  return { tags: [], links: [], assets: new Map(), activity: [], events: [], blocked: new Set(), sql: [], failActivity: false };
}

export function addAsset(s: FakeState, over: Record<string, unknown> = {}) {
  const a = { id: uuid(), status: 'active', title: null, description: null, tags: [], metadata: {}, rating: null, flag: null, ...over };
  s.assets.set(a.id as string, a);
  return a as any;
}

export function addTag(s: FakeState, name: string, over: Record<string, unknown> = {}) {
  const t = { id: uuid(), name, label: name, kind: 'free', merged_into: null, created_by: null, created_at: new Date(), ...over };
  s.tags.push(t);
  return t as any;
}

export function makeQuery(s: FakeState) {
  return async (sql: string, params: any[] = []): Promise<{ rows: any[]; rowCount?: number }> => {
    s.sql.push(sql);
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q.startsWith('SELECT id, name, label, merged_into FROM tags WHERE name IN')) return { rows: s.tags.filter((t) => params.includes(t.name)) };
    if (q.startsWith('SELECT id, name, label, merged_into FROM tags WHERE id IN')) return { rows: s.tags.filter((t) => params.includes(t.id)) };
    if (q.startsWith('SELECT id, name, label, kind, merged_into FROM tags WHERE id =')) return { rows: s.tags.filter((t) => t.id === params[0]) };
    if (q.startsWith('SELECT id, name, label, kind, created_at FROM tags WHERE id =')) return { rows: s.tags.filter((t) => t.id === params[0]) };
    if (q.startsWith('INSERT INTO tags (name, label, created_by)')) {
      for (let i = 0; i < params.length; i += 3) if (!s.tags.some((t) => t.name === params[i])) addTag(s, params[i], { label: params[i + 1], created_by: params[i + 2] });
      return { rows: [] };
    }
    if (q.startsWith('INSERT INTO tags (name, label, kind, created_by)')) {
      if (!s.tags.some((t) => t.name === params[0])) addTag(s, params[0], { label: params[1], kind: params[2], created_by: params[3] });
      return { rows: [] };
    }
    if (q.startsWith('UPDATE tags SET label')) {
      Object.assign(s.tags.find((t) => t.id === params[2])!, { label: params[0], kind: params[1] });
      return { rows: [] };
    }
    if (q.startsWith('SELECT t.id, t.name, t.label, t.kind, COALESCE')) {
      const rows = s.tags
        .filter((t) => !t.merged_into)
        .map((t) => ({ id: t.id, name: t.name, label: t.label, kind: t.kind, count: String(s.links.filter((l) => l.tag_id === t.id && s.assets.get(l.asset_id)?.status === 'active').length) }));
      return { rows: rows.sort((a, b) => Number(b.count) - Number(a.count) || a.name.localeCompare(b.name)) };
    }

    if (q.startsWith('SELECT a.tag_id, a.source, t.name FROM asset_tags')) {
      return { rows: s.links.filter((l) => l.asset_id === params[0]).map((l) => ({ tag_id: l.tag_id, source: l.source, name: s.tags.find((t) => t.id === l.tag_id)!.name })) };
    }
    if (q.startsWith('INSERT INTO asset_tags')) {
      for (const tagId of params.slice(3)) {
        if (!s.links.some((l) => l.asset_id === params[0] && l.tag_id === tagId)) s.links.push({ asset_id: params[0], tag_id: tagId, source: params[1], created_by: params[2] });
      }
      return { rows: [] };
    }
    if (q.startsWith("UPDATE asset_tags SET source = 'manual'")) {
      for (const l of s.links) if (l.asset_id === params[0] && params.slice(1).includes(l.tag_id)) l.source = 'manual';
      return { rows: [] };
    }
    if (q.startsWith('DELETE FROM asset_tags')) {
      s.links = s.links.filter((l) => !(l.asset_id === params[0] && params.slice(1).includes(l.tag_id)));
      return { rows: [] };
    }
    if (q.startsWith('UPDATE media_assets SET tags = $1::jsonb')) {
      s.assets.get(params[1])!.tags = JSON.parse(params[0]);
      return { rows: [] };
    }

    if (q.startsWith("SELECT * FROM media_assets WHERE id = $1 AND status = 'active'")) {
      const a = s.assets.get(params[0]);
      return { rows: a && a.status === 'active' ? [{ ...a }] : [] };
    }
    if (q.startsWith("SELECT id, tags, rating, flag FROM media_assets WHERE status = 'active'")) {
      return { rows: params.map((id) => s.assets.get(id)).filter((a) => a && a.status === 'active').map((a) => ({ ...a })) };
    }
    if ((q.startsWith('UPDATE media_assets SET rating =') || q.startsWith('UPDATE media_assets SET flag =')) && !q.includes('RETURNING')) {
      const col = q.includes('SET rating') ? 'rating' : 'flag';
      s.assets.get(params[1])![col] = params[0];
      return { rows: [] };
    }
    if (q.startsWith("UPDATE media_assets SET status = 'deleted'")) {
      const done = params.map((id) => s.assets.get(id)).filter((a) => a && a.status === 'active');
      for (const a of done) a.status = 'deleted';
      return { rows: done.map((a) => ({ id: a.id })) };
    }
    if (q.startsWith('UPDATE media_assets SET') && q.includes('RETURNING *')) {
      const a = s.assets.get(params[params.length - 1]);
      if (!a || a.status !== 'active') return { rows: [] };
      for (const m of q.matchAll(/(\w+) = \$(\d+)(::jsonb)?/g)) {
        if (m[1] === 'updated_at') continue;
        const v = params[Number(m[2]) - 1];
        a[m[1]] = m[3] ? JSON.parse(v) : v;
      }
      return { rows: [{ ...a }] };
    }
    if (q.includes('FROM media_items')) return { rows: params.filter((id) => s.blocked.has(id)).map((id) => ({ asset_id: id })) };
    if (q.startsWith('INSERT INTO events')) {
      s.events.push(...params.map((p) => JSON.parse(p)));
      return { rows: [] };
    }
    if (q.startsWith("SELECT diff FROM asset_activity WHERE asset_id = $1 AND action = 'tag_removed'")) {
      return { rows: s.activity.filter((a) => a.asset_id === params[0] && a.action === 'tag_removed').map((a) => ({ diff: a.diff })) };
    }
    if (q.startsWith('INSERT INTO asset_activity')) {
      if (s.failActivity) throw new Error('activity table missing');
      for (let i = 0; i < params.length; i += 5) s.activity.push({ asset_id: params[i], actor_oid: params[i + 1], actor_name: params[i + 2], action: params[i + 3], diff: JSON.parse(params[i + 4]) });
      return { rows: [] };
    }
    throw new Error(`fakeDb: unhandled SQL: ${q.slice(0, 120)}`);
  };
}
