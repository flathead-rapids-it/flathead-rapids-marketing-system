// One database role per service, allowed only the tables that service owns.
// Without this every service signs in as admin and can read or delete anything,
// including parent consent records.
//
// Each role is tied to the service's AWS IAM roles (its web API Lambda, plus its
// event Lambda if it has one) with Aurora DSQL's AWS IAM GRANT.

const RW = ['SELECT', 'INSERT', 'UPDATE'];
const RWD = [...RW, 'DELETE'];

/** Tables of the analytics service (services/10-analytics migration 001). A test keeps this list equal to the SQL. */
export const MEAS_TABLES = [
  'meas_platform', 'meas_account', 'meas_object', 'meas_link', 'meas_metric_def', 'meas_dim_def', 'meas_metric_map',
  'meas_native_obs', 'meas_obs', 'meas_curve', 'meas_obs_daily', 'meas_rollup_daily', 'meas_adapter_state', 'meas_run',
];

/** Tables of the ads manager (services/13-ads-manager migrations 001 to 003). A test keeps this list equal to the SQL. */
export const ADS_TABLES = [
  'ad_accounts', 'ad_plans', 'ad_plan_versions', 'ad_platform_refs', 'ad_jobs', 'ad_spend', 'ad_flags', 'ad_audit', 'ad_geo_place', 'ad_oauth_state',
];

/**
 * Tables that a later migration creates (Studio migration 017, creative variants). Their grant lines are tried but a
 * "does not exist" answer is skipped, so db-roles can run before that migration. Run db-roles again after it.
 */
export const OPTIONAL_TABLES = ['creative_masters', 'creative_variants'];

/** What each service may do. Anything not listed is refused by the database. */
export const SERVICE_GRANTS = {
  // role_audit (migration 002) can only grow: no UPDATE, no DELETE. Roles themselves live in Microsoft Entra.
  // feedback_entries and feedback_actions (migration 003) only grow too: no UPDATE, no DELETE.
  identity: { tables: { users: RW, role_audit: ['SELECT', 'INSERT'], feedback_entries: ['SELECT', 'INSERT'], feedback_actions: ['SELECT', 'INSERT'] } },
  // Ingest also reads media_assets, moderation_results and asset_dup_links (SELECT only) to find a photo with the same SHA-256 when an upload is confirmed.
  ingest: { tables: { upload_sessions: RW, uploaded_files: RW, contact_verifications: RW, upload_settings: RW, upload_settings_audit: RW, media_assets: ['SELECT'], moderation_results: ['SELECT'], asset_dup_links: ['SELECT'] } },
  guard: { tables: { moderation_results: RW }, eventLambda: true },
  consent: {
    tables: {
      players: RWD,
      consent_records: RWD,
      asset_consent_links: RWD,
      consent_overrides: RWD,
      consent_config: RWD,
      // The audit log can only grow: no UPDATE, no DELETE.
      consent_audit_log: ['SELECT', 'INSERT'],
    },
  },
  // Catalog reads media_items and objectives only to refuse deleting a photo that a waiting or approved post uses.
  // It owns collections, collection_assets and saved_views (a collection or view can be deleted).
  // It owns tags and asset_tags (a tag link is removed with DELETE), and asset_activity, which can only be added to (like consent_audit_log).
  catalog: { tables: { media_assets: RW, usage_records: RW, events: RW, tags: RW, asset_tags: RWD, asset_activity: ['SELECT', 'INSERT'], collections: RWD, collection_assets: RWD, saved_views: RWD, asset_dup_links: RW, media_items: ['SELECT'], media_item_assets: ['SELECT'], objectives: ['SELECT'], asset_variants: ['SELECT'], asset_thumbs: ['SELECT'], asset_playback: ['SELECT'], face_detections: ['SELECT'], face_group_person: ['SELECT'] }, eventLambda: true },
  // Catalog may also READ face_detections and face_group_person (SELECT only, no other face table): the Library filter "photos of <person>"
  // (services/05-media-catalog/src/search/query.ts). It never reads people or face crops. Studio owns them.
  // Studio owns asset_thumbs (library grid thumbnails); catalog only reads it to sign thumb_url.
  // Studio reads media_assets (read-only) to find the original and check it is approved.
  // Studio reads media_item_reels, media_items and objectives to refuse deleting a Reel that a post uses, and published_posts (SELECT only) for a Reel's post summary and usage.
  // Face tables (migrations 011 to 013) belong to Studio alone: no other service gets any grant on them. Two are append-only like consent_audit_log:
  // face_spend (the money ledger) and face_op_groups. Ops are marked, never deleted. Links are closed, never deleted, except by
  // "delete this person's face data" (face-erase.ts), which is why face_group_person has DELETE.
  // Studio also owns asset_playback (video playback copies). Its separate playback Lambda signs in as frys_studio too.
  studio: { tables: { asset_variants: RWD, asset_thumbs: RWD, faces: RWD, face_detections: RWD, face_scans: RWD, face_merges: RWD, face_group_person: RWD, face_not_same: RWD, face_ops: RW, face_op_groups: ['SELECT', 'INSERT'], face_vectors: RWD, face_spend: ['SELECT', 'INSERT'], face_flags: RW, face_group_suggestion: RWD, face_erasures: ['SELECT', 'INSERT'], reel_drafts: RWD, asset_picker_features: RWD, asset_dup_links: RW, asset_playback: RWD, reel_renders: RWD, media_assets: ['SELECT'], media_items: ['SELECT'], media_item_reels: ['SELECT'], objectives: ['SELECT'], published_posts: ['SELECT'], creative_masters: RW, creative_variants: RW }, extraRoles: ['playback-lambda', 'reel-render-lambda', 'creative-render-lambda', 'face-scan-lambda', 'face-video-lambda'] },
  // Planner reads reel_renders (SELECT only) for a post's Reel state and the not-ready checks (objectives/item-store.ts, items.ts).
  planner: { tables: { objectives: RWD, objective_kpis: RWD, media_items: RWD, media_item_assets: RWD, media_item_reels: RWD, media_item_schedules: RW, media_item_events: ['SELECT', 'INSERT'], published_posts: ['SELECT'], reel_renders: ['SELECT'] } },
  // The Publisher also owns reel_jobs, audio_beat_grids and music_catalog (migrations 003, 004 and 007). Its Reel poller Lambda signs in as frys_publisher.
  publisher: { tables: { published_posts: RW, publish_attempts: RW, reel_jobs: RW, audio_beat_grids: RW, audio_offset_calibrations: RW, music_catalog: RW }, extraRoles: ['reel-poller-lambda'] },
  // Analytics owns the meas_* tables (migration 001) and only reads what it measures: our campaigns, Reels and posts.
  // Its collector Lambda (infra/terraform/analytics-collector.tf) signs in as frys_analytics too.
  analytics: {
    extraRoles: ['analytics-collector-lambda'],
    tables: {
      ...Object.fromEntries(MEAS_TABLES.map((t) => [t, RWD])),
      published_posts: ['SELECT'], reel_renders: ['SELECT'],
      // The objective model (planner migration 007): read-only. signup_events (analytics migration 002) is its own.
      objectives: ['SELECT'], media_items: ['SELECT'], media_item_reels: ['SELECT'],
      signup_events: RWD,
    },
  },
  // The mail service (services/12-mail, infra/terraform/mail.tf). Its web API and three worker Lambdas all sign in as frys_mail.
  // Tables are added here by each migration PR (a test keeps this list equal to the SQL). None exist yet.
  // M2a (migrations 001, 002): no deletes yet. people_audit_log only grows, like consent_audit_log. A hard-delete PR widens people and the link tables.
  mail: {
    tables: {
      people: RW, contact_points: RW, person_contact_points: RW, person_relationships: RW, player_recipients: RW,
      people_audit_log: ['SELECT', 'INSERT'],
      // M2b (migrations 003, 004): no deletes. Seasons, teams and roster rows are closed, never removed.
      seasons: RW, teams: RW, roster_memberships: RW, mail_settings: RW,
      // M4 (migration 006): imports are kept, never deleted.
      mail_imports: RW, mail_import_rows: RW, mail_import_changes: RW,
      // M5 (migration 007): a recipient's undo and staff-remove delete a suppression row. The history table only grows.
      mail_suppressions: RWD, mail_contact_events: ['SELECT', 'INSERT'],
      // M6 (migration 008): versions are never updated except the approval columns, nothing is deleted.
      mail_senders: RW, mail_templates: RW, mail_template_versions: RW, message_contents: RW, message_content_versions: ['SELECT', 'INSERT'],
      // M3 (migration 005): groups and segments are archived, never removed. Only group members can be taken out of a group.
      mail_groups: RW, mail_group_members: RWD, mail_segments: RW,
      // M7a (migration 009): sends and recipients are updated, never deleted. The player rows and the log only grow.
      mail_sends: RW, mail_recipients: RW, mail_recipient_players: ['SELECT', 'INSERT'], mail_send_control: RW, mail_send_log: ['SELECT', 'INSERT'],
      // Migration 010, postal addresses are closed (removed_at), never deleted. Club records only, no mail code reads them.
      person_postal_addresses: RW,
      // M7b (migration 011): events only grow.
      mail_events: ['SELECT', 'INSERT'],
      // Migration 012 (GotSport import): runs, rows and history are kept. Nothing is deleted.
      gs_import_runs: RW, gs_import_rows: RW, gs_person_ids: RW, gs_team_versions: RW, gs_dup_suggestions: RW,
      // Migration 013 (people merge): the merge log. Nothing is deleted, a merge is marked undone.
      people_merges: RW,
    },
    extraRoles: ['mail-send', 'mail-events', 'mail-sweeper'].map((n) => `${n}-lambda`) },
  // The ads manager (services/13-ads-manager, infra/terraform/ads.tf). Two roles (review H3):
  //   frys_ads      the executor and kill Lambdas. They create, pause and settle, so they write refs, the money ledger and the flags.
  //   frys_ads_api  the web API Lambda, the most exposed one. It reads accounts, flags, refs and spend and cannot write them.
  // Plans, accounts, refs, jobs and the place cache may be removed. The flags are switched, never removed.
  // Plan versions, the money ledger and the audit log only grow: no UPDATE, no DELETE. The rest is read-only.
  ads: {
    noApiRole: true,
    extraRoles: ['ads-executor-lambda', 'ads-kill-lambda'],
    tables: {
      ad_accounts: RWD, ad_plans: RWD, ad_geo_place: RWD, ad_platform_refs: RWD, ad_jobs: RWD,
      ad_flags: RW,
      ad_plan_versions: ['SELECT', 'INSERT'], ad_spend: ['SELECT', 'INSERT'], ad_audit: ['SELECT', 'INSERT'],
      ad_oauth_state: ['SELECT', 'INSERT'],
      objectives: ['SELECT'], media_items: ['SELECT'], media_item_assets: ['SELECT'], asset_variants: ['SELECT'],
      // Creative variants (Studio migration 017): the executor reads the rendered variants of a plan's master.
      creative_masters: ['SELECT'], creative_variants: ['SELECT'],
    },
  },
  // The ads web API. NO write on ad_flags, ad_accounts, ad_platform_refs or ad_spend, and no DELETE anywhere, so a hole in the
  // API cannot flip a switch, change a cap or credential_ref, hide a ref from the kill sweep, or free its own reserve.
  // Flag changes go through the kill Lambda (action set_flag, admin token, see kill/run.ts).
  // shortcut: ad_plans keeps UPDATE (approve, go-live request and reopen change status and approved_by through the API). DSQL has no
  // triggers, so draft-only columns cannot be enforced in the database yet. Upgrade: move those transitions behind the executor.
  ads_api: {
    noApiRole: true,
    extraRoles: ['ads-api-lambda', 'ads-credentials-lambda'], // the credentials Lambda (Settings > Credentials) needs only the audit table: reads and inserts there
    tables: {
      ad_flags: ['SELECT'], ad_accounts: ['SELECT'], ad_platform_refs: ['SELECT'], ad_spend: ['SELECT'], ad_geo_place: ['SELECT'],
      ad_plans: RW, ad_jobs: ['SELECT', 'INSERT'],
      ad_plan_versions: ['SELECT', 'INSERT'], ad_audit: ['SELECT', 'INSERT'],
      ad_oauth_state: ['SELECT', 'INSERT'], // the credentials Lambda (Amazon grant state): insert-only, the state is signed with a key the API role cannot read
      objectives: ['SELECT'], media_items: ['SELECT'], media_item_assets: ['SELECT'], asset_variants: ['SELECT'],
      creative_masters: ['SELECT'], creative_variants: ['SELECT'],
    },
  },
  // The beat analyzer Lambda (no web API) may only read and update its result rows. It never inserts: the Publisher creates the pending row.
  beat: { tables: { audio_beat_grids: ['SELECT', 'UPDATE'] }, noApiRole: true, extraRoles: ['beat-analyze-lambda'] },
};

export const roleName = (service) => `frys_${service}`;

/** IAM role ARNs that may sign in as the service's database role. */
export function iamRolesFor(service, { accountId, prefix }) {
  const arns = SERVICE_GRANTS[service].noApiRole ? [] : [`arn:aws:iam::${accountId}:role/${prefix}-${service}-api`];
  if (SERVICE_GRANTS[service].eventLambda) arns.push(`arn:aws:iam::${accountId}:role/${prefix}-${service}-lambda`);
  for (const name of SERVICE_GRANTS[service].extraRoles ?? []) arns.push(`arn:aws:iam::${accountId}:role/${prefix}-${name}`);
  return arns;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ARN = /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_-]+$/;

/**
 * The SQL to run, as a list of { sql, okIfExists }. Pure, so it can be tested.
 * Values are checked against strict patterns because DDL cannot use $1 parameters.
 */
export function planRoles({ accountId, prefix }) {
  if (!/^\d{12}$/.test(accountId)) throw new Error(`Bad AWS account id: ${accountId}`);
  if (!/^[a-z0-9-]+$/.test(prefix)) throw new Error(`Bad name prefix: ${prefix}`);
  const steps = [];
  for (const [service, { tables }] of Object.entries(SERVICE_GRANTS)) {
    const role = roleName(service);
    if (!IDENT.test(role)) throw new Error(`Bad role name: ${role}`);
    steps.push({ sql: `CREATE ROLE ${role} WITH LOGIN`, okIfExists: true });
    for (const arn of iamRolesFor(service, { accountId, prefix })) {
      if (!ARN.test(arn)) throw new Error(`Bad IAM role ARN: ${arn}`);
      steps.push({ sql: `AWS IAM GRANT ${role} TO '${arn}'`, okIfExists: true });
    }
    // No GRANT USAGE ON SCHEMA public: DSQL refuses it ("system entity"), and the table
    // grants below are enough.
    for (const [table, privileges] of Object.entries(tables)) {
      if (!IDENT.test(table)) throw new Error(`Bad table name: ${table}`);
      const step = { sql: `GRANT ${privileges.join(', ')} ON ${table} TO ${role}`, okIfExists: false };
      if (OPTIONAL_TABLES.includes(table)) step.okIfMissing = true;
      steps.push(step);
    }
  }
  return steps;
}

/**
 * Cut-over step for H3, run ONLY after the API Lambda signs in as frys_ads_api (ads.tf deployed): takes the API's IAM role away
 * from the shared frys_ads role. Kept out of planRoles so a plain db-roles run never removes a sign-in.
 */
export function planAdsApiCutover({ accountId, prefix }) {
  if (!/^\d{12}$/.test(accountId)) throw new Error(`Bad AWS account id: ${accountId}`);
  if (!/^[a-z0-9-]+$/.test(prefix)) throw new Error(`Bad name prefix: ${prefix}`);
  const arn = `arn:aws:iam::${accountId}:role/${prefix}-ads-api-lambda`;
  if (!ARN.test(arn)) throw new Error(`Bad IAM role ARN: ${arn}`);
  return [{ sql: `AWS IAM REVOKE ${roleName('ads')} FROM '${arn}'`, okIfExists: false }];
}

const EXISTS = /already exists|duplicate|already (granted|mapped)/i;
const MISSING = /does not exist|undefined.table/i;

/** Runs the plan. Safe to run again: "already exists" answers are skipped. */
export async function applyRoles(db, steps, log = () => {}) {
  for (const { sql, okIfExists, okIfMissing } of steps) {
    try {
      await db.query(sql);
      log(`ok    ${sql}`);
    } catch (err) {
      if (okIfExists && EXISTS.test(String(err?.message))) {
        log(`skip  ${sql} (already there)`);
        continue;
      }
      if (okIfMissing && MISSING.test(String(err?.message))) {
        log(`skip  ${sql} (table not created yet, run db-roles again after its migration)`);
        continue;
      }
      throw new Error(`${sql}: ${err?.message ?? err}`);
    }
  }
}
