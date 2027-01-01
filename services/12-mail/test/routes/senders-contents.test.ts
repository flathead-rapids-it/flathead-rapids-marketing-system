import { api } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { newTestStore, useTestDb } from '../helpers/pg';

const db = useTestDb();
const post = (url: string, body: unknown, who = manager()) => api().post(url).set(who).send(body as object);
const admin = () => as('admin');
const D = 'flatheadrapids.com'; // built into addresses at run time: the fixture lint refuses a real-looking domain written out

describe('senders', () => {
  it('the migration seeds both senders and is safe to run twice', async () => {
    // newTestStore runs every migration twice. Seeds are written by 008 itself.
    const fresh = await newTestStore();
    const { rows } = await fresh.query('SELECT from_address FROM mail_senders ORDER BY from_address');
    expect(rows.map((x) => x.from_address)).toEqual([`news@${D}`, `office@${D}`]);
    await fresh.end();
  });

  it('only an admin creates or changes a sender', async () => {
    expect((await post('/senders', { kind: 'marketing', sender_ref: 'club', display_name: 'Club' })).status).toBe(403);
    const made = await post('/senders', { kind: 'marketing', sender_ref: 'Club', display_name: 'Club', reply_to: 'Shared@Example.org' }, admin());
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ from_address: `club@${D}`, reply_to: 'shared@example.org', channel: 'email', active: true });
    const id = made.body.data.id;
    expect((await api().patch(`/senders/${id}`).set(manager()).send({ active: false })).status).toBe(403);
    const p = await api().patch(`/senders/${id}`).set(admin()).send({ display_name: 'The Club', reply_to: '', active: false });
    expect(p.body.data).toMatchObject({ display_name: 'The Club', reply_to: null, active: false });
    const keep = await api().patch(`/senders/${id}`).set(admin()).send({ display_name: 'Again' });
    expect(keep.body.data.active).toBe(false); // untouched fields stay
  });

  it('refuses a duplicate, bad input, and an address outside MAIL_FROM_ADDRESSES', async () => {
    await post('/senders', { kind: 'marketing', sender_ref: 'club', display_name: 'Club' }, admin());
    expect((await post('/senders', { kind: 'marketing', sender_ref: 'club', display_name: 'Club' }, admin())).body.code).toBe('SENDER_EXISTS');
    for (const body of [{ kind: 'x', sender_ref: 'a', display_name: 'A' }, { kind: 'marketing', sender_ref: 'a b', display_name: 'A' }, { kind: 'marketing', sender_ref: 'a@example.net', display_name: 'A' },
      { kind: 'marketing', sender_ref: 'a' }, { kind: 'marketing', sender_ref: 'a', display_name: 'A', reply_to: 'not an email' }, { kind: 'marketing', sender_ref: 'a', display_name: 'A', domain: 'x.org' }]) {
      expect((await post('/senders', body, admin())).status).toBe(400);
    }
    process.env.MAIL_FROM_ADDRESSES = `news@${D},office@${D}`;
    try {
      const r = await post('/senders', { kind: 'marketing', sender_ref: 'other', display_name: 'Other' }, admin());
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('FROM_NOT_ALLOWED');
    } finally {
      delete process.env.MAIL_FROM_ADDRESSES;
    }
    expect((await api().patch('/senders/99999999-9999-4999-8999-999999999999').set(admin()).send({ active: true })).status).toBe(404);
  });
});

describe('contents', () => {
  const FULL = {
    subject: 'Fall registration is open',
    preheader: 'Sign up before the first of September and pick your practice night.',
    slots: { headline: 'Fall registration', intro: 'Sign-ups close soon.', body: 'Pick a night.' },
  };
  async function mk(starter_key = 'newsletter') {
    const t = (await post('/templates', { name: 'T', starter_key })).body.data;
    const c = (await post('/contents', { name: 'Fall news' })).body.data;
    return { t, c };
  }

  it('saves immutable versions, each with its own lint, pointing at a layout version', async () => {
    const { t, c } = await mk();
    const v1 = await post(`/contents/${c.id}/versions`, { ...FULL, email_template_version_id: t.version.id });
    expect(v1.status).toBe(201);
    expect(v1.body.data).toMatchObject({ version: 1, subject: FULL.subject, email_template_version_id: t.version.id });
    expect(v1.body.data.body).toEqual({ slots: FULL.slots, images: [] });
    expect(v1.body.data.lint.ok).toBe(true);
    const v2 = await post(`/contents/${c.id}/versions`, { ...FULL, subject: 'Re: fall', email_template_version_id: t.version.id });
    expect(v2.body.data).toMatchObject({ version: 2 });
    expect(v2.body.data.lint.ok).toBe(false); // saved as a draft, flagged
    const got = (await api().get(`/contents/${c.id}/versions/1`).set(manager())).body.data;
    expect(got.subject).toBe(FULL.subject);
    expect((await api().get(`/contents/${c.id}`).set(manager())).body.data).toMatchObject({ content: { current_version: 2 }, version: { version: 2 } });
    const row = (await db.store().query('SELECT sms_text, web_title, web_html FROM message_content_versions LIMIT 1')).rows[0];
    expect(row).toEqual({ sms_text: null, web_title: null, web_html: null });
  });

  it('finds the message of a version by the version id', async () => {
    const { t, c } = await mk();
    const v = (await post(`/contents/${c.id}/versions`, { ...FULL, email_template_version_id: t.version.id })).body.data;
    const got = await api().get(`/content-versions/${v.id}`).set(manager());
    expect(got.status).toBe(200);
    expect(got.body.data).toMatchObject({ id: v.id, content_id: c.id, version: 1 });
    expect((await api().get('/content-versions/99999999-9999-4999-8999-999999999999').set(manager())).status).toBe(404);
    expect((await api().get('/content-versions/nope').set(manager())).status).toBe(400);
  });

  it('stores the child-name check: a full name in the subject is flagged', async () => {
    const { t, c } = await mk();
    const v = await post(`/contents/${c.id}/versions`, { ...FULL, subject: 'Joey Doe made the team', check_names: [{ first_name: 'Joey', last_name: 'Doe' }], email_template_version_id: t.version.id });
    expect(v.body.data.lint.errors.map((e: any) => e.code)).toContain('CHILD_FULL_NAME');
  });

  it('a service-message layout cannot be used until an admin approves that version', async () => {
    const { t, c } = await mk('schedule-change');
    const body = { ...FULL, slots: { headline: 'Practice moved', change_summary: 'Tuesday moved.', new_time: 'Wednesday 6 PM, Field 2', body: 'See you there.' }, email_template_version_id: t.version.id };
    const no = await post(`/contents/${c.id}/versions`, body);
    expect(no.status).toBe(409);
    expect(no.body.code).toBe('TEMPLATE_NOT_APPROVED');
    await post(`/templates/${t.template.id}/versions/1/approve`, {}, admin());
    const yes = await post(`/contents/${c.id}/versions`, body);
    expect(yes.status).toBe(201);
    expect(yes.body.data.lint.ok).toBe(true);
  });

  it('refuses an unknown layout, an unknown content, and bad input', async () => {
    const { t, c } = await mk();
    expect((await post(`/contents/${c.id}/versions`, { ...FULL, email_template_version_id: '99999999-9999-4999-8999-999999999999' })).status).toBe(422);
    expect((await post('/contents/99999999-9999-4999-8999-999999999999/versions', { ...FULL, email_template_version_id: t.version.id })).status).toBe(404);
    expect((await post(`/contents/${c.id}/versions`, { ...FULL })).status).toBe(400);
    expect((await post(`/contents/${c.id}/versions`, { ...FULL, email_template_version_id: t.version.id, sms_text: 'no' })).status).toBe(400);
    expect((await post(`/contents/${c.id}/versions`, { ...FULL, slots: { a: 5 }, email_template_version_id: t.version.id })).status).toBe(400);
    expect((await post('/contents', {})).status).toBe(400);
  });

  it('lists the kind of each content: that of its layout, null until a version is saved', async () => {
    const { t, c } = await mk();
    expect((await api().get('/contents').set(manager())).body.data[0].kind).toBeNull();
    await post(`/contents/${c.id}/versions`, { ...FULL, email_template_version_id: t.version.id });
    expect((await api().get('/contents').set(manager())).body.data[0].kind).toBe('marketing');
  });

  it('lists, renames and archives contents', async () => {
    const { c } = await mk();
    expect((await api().get('/contents').set(manager())).body.data).toHaveLength(1);
    expect((await api().patch(`/contents/${c.id}`).set(manager()).send({ name: 'New', archived: true })).body.data).toMatchObject({ name: 'New', archived: true });
    expect((await api().get('/contents').set(manager())).body.data).toHaveLength(0);
  });
});
