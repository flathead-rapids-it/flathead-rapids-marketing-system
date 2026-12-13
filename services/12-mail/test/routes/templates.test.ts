import { api } from '../helpers/api';
import { as, manager, STAFF_OID } from '../helpers/auth';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();

const post = (url: string, body: unknown, who = manager()) => api().post(url).set(who).send(body as object);
const FULL = {
  subject: 'Fall registration is open',
  preheader: 'Sign up before the first of September and pick your practice night.',
  slots: { headline: 'Fall registration', intro: 'Sign-ups close soon.', body: 'Pick a night.', who_to_ask: 'Questions? Ask {{coach_name}}.' },
};

async function mkTemplate(starter_key = 'newsletter', name = 'Newsletter') {
  const r = await post('/templates', { name, starter_key });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.data as { template: any; version: any };
}

describe('starters and templates', () => {
  it('lists the four starters without their MJML', async () => {
    const r = await api().get('/template-starters').set(manager());
    expect(r.body.data.map((s: any) => [s.key, s.kind])).toEqual([['newsletter', 'marketing'], ['event', 'marketing'], ['plain-letter', 'marketing'], ['schedule-change', 'guaranteed']]);
    expect(JSON.stringify(r.body)).not.toContain('<mjml');
  });

  it('creates a template from a starter: version 1, lint stored, who made it', async () => {
    const { template, version } = await mkTemplate();
    expect(template).toMatchObject({ kind: 'marketing', starter_key: 'newsletter', current_version: 1, created_by: STAFF_OID });
    expect(version).toMatchObject({ version: 1, approved_by: null });
    expect(version.lint).toMatchObject({ ok: true, errors: [] });
    expect(version.mjml).toContain('<mjml');
  });

  it('creates from custom MJML, and refuses broken MJML with the reason', async () => {
    const ok = await post('/templates', { name: 'Mine', kind: 'marketing', mjml: '<mjml lang="en"><mj-body><mj-section><mj-column><mj-text>Hi</mj-text></mj-column></mj-section></mj-body></mjml>' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.version.lint.ok).toBe(false); // saved, but lint says why it cannot be sent
    const bad = await post('/templates', { name: 'Bad', kind: 'marketing', mjml: '<mjml><mj-body><mj-nope/></mj-body></mjml>' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('MJML_INVALID');
    expect((await db.store().query('SELECT id FROM mail_templates')).rows).toHaveLength(1);
  });

  it.each([
    [{ starter_key: 'newsletter' }],
    [{ name: 'x' }],
    [{ name: 'x', starter_key: 'nope' }],
    [{ name: 'x', starter_key: 'newsletter', kind: 'guaranteed' }],
    [{ name: 'x', starter_key: 'newsletter', mjml: '<mjml/>' }],
    [{ name: 'x', kind: 'sms', mjml: '<mjml/>' }],
    [{ name: 'x', kind: 'marketing' }],
    [{ name: 'x', kind: 'marketing', mjml: 'y'.repeat(91 * 1024) }],
    [{ name: 'x', starter_key: 'newsletter', surprise: 1 }],
  ])('refuses bad input %j', async (body) => {
    expect((await post('/templates', body)).status).toBe(400);
  });

  it('lists, reads, renames and archives', async () => {
    const { template } = await mkTemplate();
    expect((await api().get('/templates').set(manager())).body.data[0]).toMatchObject({ id: template.id, current_version: 1 });
    expect((await api().get(`/templates/${template.id}`).set(manager())).body.data.version.version).toBe(1);
    expect((await api().patch(`/templates/${template.id}`).set(manager()).send({ name: 'Renamed' })).body.data.name).toBe('Renamed');
    await api().patch(`/templates/${template.id}`).set(manager()).send({ archived: true });
    expect((await api().get('/templates').set(manager())).body.data).toHaveLength(0);
    expect((await api().get('/templates?archived=true').set(manager())).body.data).toHaveLength(1);
    expect((await api().get('/templates/99999999-9999-4999-8999-999999999999').set(manager())).status).toBe(404);
    expect((await api().get('/templates/nope').set(manager())).status).toBe(400);
  });

  it('a change is a new version, and old versions stay as they were', async () => {
    const { template, version } = await mkTemplate();
    const v2 = await post(`/templates/${template.id}/versions`, { mjml: version.mjml.replace('#1d3557', '#1d3558'), note: 'band colour' });
    expect(v2.status).toBe(201);
    expect(v2.body.data).toMatchObject({ version: 2, note: 'band colour' });
    const list = (await api().get(`/templates/${template.id}/versions`).set(manager())).body.data;
    expect(list.map((v: any) => v.version)).toEqual([2, 1]);
    expect(list[0].mjml).toBeUndefined(); // the list is light; one version has the MJML
    const v1 = (await api().get(`/templates/${template.id}/versions/1`).set(manager())).body.data;
    expect(v1.mjml).toBe(version.mjml);
    expect((await api().get(`/templates/${template.id}`).set(manager())).body.data.template.current_version).toBe(2);
    expect((await api().get(`/templates/${template.id}/versions/9`).set(manager())).status).toBe(404);
    expect((await api().get(`/templates/${template.id}/versions/zero`).set(manager())).status).toBe(400);
    expect((await post('/templates/99999999-9999-4999-8999-999999999999/versions', { mjml: version.mjml })).status).toBe(404);
  });
});

describe('guaranteed templates need an admin to approve a version', () => {
  it('a manager cannot approve; an admin can, once; the approver is recorded', async () => {
    const { template } = await mkTemplate('schedule-change', 'Schedule change');
    expect(template.kind).toBe('guaranteed');
    const url = `/templates/${template.id}/versions/1/approve`;
    expect((await post(url, {})).status).toBe(403);
    const ok = await post(url, {}, as('admin', STAFF_OID));
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ approved_by: STAFF_OID });
    expect(ok.body.data.approved_at).toBeTruthy();
    expect((await post(url, {}, as('admin'))).body.code).toBe('ALREADY_APPROVED');
    expect((await post(`/templates/${template.id}/versions/7/approve`, {}, as('admin'))).status).toBe(404);
  });

  it('a new version is not approved until an admin approves it', async () => {
    const { template, version } = await mkTemplate('schedule-change', 'Schedule change');
    await post(`/templates/${template.id}/versions/1/approve`, {}, as('admin'));
    const v2 = await post(`/templates/${template.id}/versions`, { mjml: version.mjml });
    expect(v2.body.data.approved_by).toBeNull();
  });

  it('a marketing version is never "approved"', async () => {
    const { template } = await mkTemplate();
    const r = await post(`/templates/${template.id}/versions/1/approve`, {}, as('admin'));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('NOT_GUARANTEED');
  });

  it('a version with lint errors cannot be approved', async () => {
    const { template, version } = await mkTemplate('schedule-change', 'Schedule change');
    const v2 = await post(`/templates/${template.id}/versions`, { mjml: version.mjml.replace('Flathead Rapids Youth Soccer</p>', 'Flathead Rapids Youth Soccer <a href="{{unsubscribe_url}}">Unsubscribe</a></p>') });
    expect(v2.body.data.lint.ok).toBe(false);
    expect((await post(`/templates/${template.id}/versions/2/approve`, {}, as('admin'))).body.code).toBe('LINT_ERRORS');
  });
});

describe('preview', () => {
  it('renders a saved version with sample data and merge tags filled', async () => {
    const { version } = await mkTemplate();
    const r = await post('/templates/preview', { template_version_id: version.id, content: FULL });
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d.subject).toBe(FULL.subject);
    expect(d.html).toContain('Hi Riley,');
    expect(d.html).toContain('Questions? Ask Coach Robin.');
    expect(d.html).toContain('href="https://example.org/unsubscribe/sample"');
    expect(d.html).toContain('PO Box 2336, Columbia Falls, MT 59912');
    expect(d.text).toContain('Hi Riley,');
    expect(d.bytes).toBeGreaterThan(1000);
    expect(d.lint.ok).toBe(true);
  });

  it('falls back to "there", drops the who-to-ask line when the sample has no coach', async () => {
    const { version } = await mkTemplate();
    const r = await post('/templates/preview', { template_version_id: version.id, content: FULL, sample: { first_name: '', coach_name: '' } });
    expect(r.body.data.html).toContain('Hi there,');
    expect(r.body.data.html).not.toContain('Questions?');
    expect(r.body.data.text).not.toContain('Questions?');
  });

  it('fill: false keeps the tags for the send worker', async () => {
    const { version } = await mkTemplate();
    const r = await post('/templates/preview', { template_version_id: version.id, content: FULL, fill: false });
    expect(r.body.data.html).toContain('{{first_name|there}}');
    expect(r.body.data.html).toContain('{{unsubscribe_url}}');
  });

  it('previews without a saved template, with example words when no content is sent', async () => {
    const { version } = await mkTemplate();
    const r = await post('/templates/preview', { mjml: version.mjml, kind: 'marketing' });
    expect(r.status).toBe(200);
    expect(r.body.data.lint.ok).toBe(true);
  });

  it('shows lint problems in the answer (not as an error)', async () => {
    const { version } = await mkTemplate();
    const r = await post('/templates/preview', { template_version_id: version.id, content: { ...FULL, subject: 'Re: hi', slots: { ...FULL.slots, image_url: 'http://example.org/a.jpg', image_alt: '' } } });
    expect(r.status).toBe(200);
    expect(r.body.data.lint.ok).toBe(false);
    expect(r.body.data.lint.errors.map((e: any) => e.code)).toEqual(expect.arrayContaining(['SUBJECT_FAKE_REPLY', 'IMG_ALT_MISSING', 'IMG_NOT_HTTPS']));
  });

  it('refuses unknown versions, bad input, broken MJML, and a non-https sample link', async () => {
    expect((await post('/templates/preview', { template_version_id: '99999999-9999-4999-8999-999999999999' })).status).toBe(422);
    expect((await post('/templates/preview', {})).status).toBe(400);
    expect((await post('/templates/preview', { mjml: '<mjml><mj-body><mj-nope/></mj-body></mjml>', kind: 'marketing' })).body.code).toBe('MJML_INVALID');
    const { version } = await mkTemplate();
    expect((await post('/templates/preview', { template_version_id: version.id, sample: { unsubscribe_url: 'http://x.example.org' } })).status).toBe(400);
    expect((await post('/templates/preview', { template_version_id: version.id, sample: { bogus: 'x' } })).status).toBe(400);
    expect((await post('/templates/preview', { template_version_id: version.id, content: { slots: { 'Bad Name': 'x' } } })).status).toBe(400);
  });
});
