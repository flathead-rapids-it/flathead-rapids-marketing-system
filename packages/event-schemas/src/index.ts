/**
 * Shared EventBridge event schemas for the FRYS Marketing System.
 * Every service that emits or consumes events imports types from here.
 * This ensures the event contract is typed and consistent across services.
 */

// ─── Media Ingest ────────────────────────────────────────────────────────────

// Events below may carry uploader_name, uploader_contact_kind and uploader_contact: who sent the file.
// They are absent for files that arrived before tracking, or by inbound email or SMS.

export interface MediaUploadedAnonymousEvent {
  source: 'frys.ingest';
  'detail-type': 'media.uploaded.anonymous';
  detail: {
    file_id: string;
    session_id: string;
    storage_key: string;
    mime_type: string;
    size_bytes: number;
    /** SHA-256 of the file bytes, read from S3 by the server. Absent for older files and inbound email or SMS. */
    content_sha256?: string;

    uploader_name?: string;
    uploader_contact_kind?: 'email' | 'phone';
    uploader_contact?: string;
  };
}

export interface MediaUploadedAuthenticatedEvent {
  source: 'frys.ingest';
  'detail-type': 'media.uploaded.authenticated';
  detail: {
    file_id: string;
    session_id: string;
    storage_key: string;
    user_id: string;
    mime_type: string;
    size_bytes: number;
    /** SHA-256 of the file bytes, read from S3 by the server. Absent for older files and inbound email or SMS. */
    content_sha256?: string;

    uploader_name?: string;
    uploader_contact_kind?: 'email' | 'phone';
    uploader_contact?: string;
  };
}

// ─── Media Guard ─────────────────────────────────────────────────────────────

export interface MediaGuardApprovedEvent {
  source: 'frys.guard';
  'detail-type': 'media.guard.approved';
  detail: {
    file_id: string;
    /** Where the file sits in the quarantine bucket. */
    storage_key: string;
    mime_type: string;
    size_bytes: number;
    scores: { explicit: number; violence: number; hate_symbols: number };
    content_sha256?: string;

    uploader_name?: string;
    uploader_contact_kind?: 'email' | 'phone';
    uploader_contact?: string;
  };
}

export interface MediaGuardRejectedEvent {
  source: 'frys.guard';
  'detail-type': 'media.guard.rejected';
  detail: {
    file_id: string;
    scores: { explicit: number; violence: number; hate_symbols: number };
    reason: string;
  };
}

export interface MediaGuardManualReviewEvent {
  source: 'frys.guard';
  'detail-type': 'media.guard.manual_review';
  detail: {
    file_id: string;
    scores: { explicit: number; violence: number; hate_symbols: number };
  };
}

// ─── Consent & Rights ────────────────────────────────────────────────────────

export interface ConsentGrantedEvent {
  source: 'frys.consent';
  'detail-type': 'consent.granted';
  detail: { player_id: string; uses: string[] };
}

export interface ConsentRevokedEvent {
  source: 'frys.consent';
  'detail-type': 'consent.revoked';
  detail: { player_id: string; uses: string[] };
}

export interface ConsentExpiringSoonEvent {
  source: 'frys.consent';
  'detail-type': 'consent.expiring_soon';
  detail: { player_id: string; expires_at: string };
}

export interface ConsentOverrideGrantedEvent {
  source: 'frys.consent';
  'detail-type': 'consent.override.granted';
  detail: { asset_id: string; granted_by: string; reason: string; expires_at: string | null };
}

export interface ConsentOverrideExpiredEvent {
  source: 'frys.consent';
  'detail-type': 'consent.override.expired';
  detail: { asset_id: string };
}

// ─── Media Catalog ───────────────────────────────────────────────────────────

export interface CatalogAssetCreatedEvent {
  source: 'frys.catalog';
  'detail-type': 'catalog.asset.created';
  detail: { asset_id: string; media_type: 'photo' | 'video' | 'document'; tags: string[] };
}

export interface CatalogAssetUpdatedEvent {
  source: 'frys.catalog';
  'detail-type': 'catalog.asset.updated';
  detail: { asset_id: string; changed_fields: string[] };
}

export interface CatalogAssetDeletedEvent {
  source: 'frys.catalog';
  'detail-type': 'catalog.asset.deleted';
  detail: { asset_id: string };
}

export interface CatalogAssetPurgedEvent {
  source: 'frys.catalog';
  'detail-type': 'catalog.asset.purged';
  detail: { asset_id: string };
}

// ─── Asset Studio ────────────────────────────────────────────────────────────

export interface StudioVariantsGeneratedEvent {
  source: 'frys.studio';
  'detail-type': 'studio.variants.generated';
  detail: { asset_id: string; variant_ids: string[]; focus_source: 'auto' | 'manual' };
}

// ─── Campaign Planner ────────────────────────────────────────────────────────

export interface CampaignSubmittedEvent {
  source: 'frys.campaigns';
  'detail-type': 'campaign.submitted';
  detail: { campaign_id: string; submitted_by: string };
}

export interface CampaignApprovedEvent {
  source: 'frys.campaigns';
  'detail-type': 'campaign.approved';
  detail: { campaign_id: string; approved_by: string };
}

export interface CampaignPostedEvent {
  source: 'frys.campaigns';
  'detail-type': 'campaign.posted';
  detail: { campaign_id: string; posted_by: string };
}

export interface CampaignActivatedEvent {
  source: 'frys.campaigns';
  'detail-type': 'campaign.activated';
  detail: { campaign_id: string };
}

export interface CampaignPausedEvent {
  source: 'frys.campaigns';
  'detail-type': 'campaign.paused';
  detail: { campaign_id: string };
}

export interface CampaignCompletedEvent {
  source: 'frys.campaigns';
  'detail-type': 'campaign.completed';
  detail: { campaign_id: string };
}

export interface CampaignBudgetPacingAlertEvent {
  source: 'frys.campaigns';
  'detail-type': 'campaign.budget.pacing_alert';
  detail: { campaign_id: string; pct_spent: number; pct_elapsed: number };
}

// ─── Channel Publisher ───────────────────────────────────────────────────────

export interface ChannelPublishedEvent {
  source: 'frys.publisher';
  'detail-type': 'channel.published';
  detail: { post_id: string; campaign_id: string; channel: 'facebook' | 'instagram'; channel_post_id: string; dry_run: boolean };
}

export interface ChannelPublishFailedEvent {
  source: 'frys.publisher';
  'detail-type': 'channel.publish_failed';
  detail: { campaign_id: string; channel: 'facebook' | 'instagram'; error: string; attempt: number };
}

export interface ChannelCredentialExpiringEvent {
  source: 'frys.publisher';
  'detail-type': 'channel.credential_expiring';
  detail: { channel: string; expires_at: string };
}

// ─── Union type (all events) ─────────────────────────────────────────────────

export type FRYSEvent =
  | MediaUploadedAnonymousEvent
  | MediaUploadedAuthenticatedEvent
  | MediaGuardApprovedEvent
  | MediaGuardRejectedEvent
  | MediaGuardManualReviewEvent
  | ConsentGrantedEvent
  | ConsentRevokedEvent
  | ConsentExpiringSoonEvent
  | ConsentOverrideGrantedEvent
  | ConsentOverrideExpiredEvent
  | CatalogAssetCreatedEvent
  | CatalogAssetUpdatedEvent
  | CatalogAssetDeletedEvent
  | CatalogAssetPurgedEvent
  | StudioVariantsGeneratedEvent
  | CampaignSubmittedEvent
  | CampaignApprovedEvent
  | CampaignPostedEvent
  | CampaignActivatedEvent
  | CampaignPausedEvent
  | CampaignCompletedEvent
  | CampaignBudgetPacingAlertEvent
  | ChannelPublishedEvent
  | ChannelPublishFailedEvent
  | ChannelCredentialExpiringEvent;
