// The credentials the owner can check and change from Settings > Credentials. Names and shapes only, never a value.
// Secret names come from Terraform (CREDENTIAL_SECRET_NAMES), so the API can only touch the secrets listed there.
// Shapes follow docs/ads-naming.md and infra/terraform/ads-secrets.tf, secrets.tf and analytics-secrets.tf.

export type FieldKind = 'secret' | 'id';
export interface FieldDef { key: string; label: string; kind: FieldKind; required: boolean; help: string }
export interface ChannelDef {
  id: string;
  label: string;
  group: 'ads' | 'publisher';
  /** json: the secret holds a JSON object, one field per key. plain: the secret is the token itself (one field, `token`). */
  format: 'json' | 'plain';
  fields: FieldDef[];
  help: string;
}

const f = (key: string, label: string, kind: FieldKind, required: boolean, help: string): FieldDef => ({ key, label, kind, required, help });

const X_FIELDS = [
  f('client_id', 'OAuth 2.0 client id', 'id', true, 'X developer console, your app, Keys and tokens, OAuth 2.0 Client ID (turn OAuth 2.0 on in the app settings first).'),
  f('client_secret', 'OAuth 2.0 client secret', 'secret', true, 'Same page. Shown once. The app type must be Web App or Automated App (a confidential client).'),
  f('refresh_token', 'Refresh token', 'secret', true, 'Made by Connect X (or the one-time token exchange). It changes by itself every time the access token is renewed; do not paste an old one.'),
  f('account_id', 'Ad account id', 'id', true, 'The X Ads account id (a short code, not the @handle).'),
  f('funding_instrument_id', 'Funding instrument id', 'id', true, 'The payment method on the ad account. The X adapter refuses to create or edit ads without it.'),
];

export const CHANNELS: ChannelDef[] = [
  {
    id: 'meta_ads', label: 'Meta ads (Facebook, Instagram)', group: 'ads', format: 'json',
    help: 'Used to create and manage paid ads. A different token from the one that posts (that is Meta posting, below).',
    fields: [
      f('system_user_token', 'System user token', 'secret', true, 'Business Settings, System users, Generate token. Needs ads_management and ads_read.'),
      f('ad_account_id', 'Ad account id', 'id', false, 'act_ followed by digits. The ad account must be assigned to the system user with manage rights.'),
    ],
  },
  {
    id: 'google_ads', label: 'Google Ads and YouTube', group: 'ads', format: 'json',
    help: 'OAuth client plus a refresh token from a person who has access to the Google Ads account.',
    fields: [
      f('client_id', 'OAuth client id', 'id', true, 'Google Cloud console, APIs and services, Credentials.'),
      f('client_secret', 'OAuth client secret', 'secret', true, 'Same page as the client id.'),
      f('refresh_token', 'Refresh token', 'secret', true, 'From the consent step, signed in as the person with Google Ads access.'),
      f('customer_id', 'Customer id', 'id', true, 'The 10-digit Google Ads customer id, digits only.'),
      f('login_customer_id', 'Manager (MCC) id', 'id', false, 'Only if the account is reached through a manager account.'),
      f('developer_token', 'Developer token', 'secret', false, 'Not used by the adapter today (Google ended developer tokens). Store one only if Google asks for it again.'),
    ],
  },
  {
    id: 'tiktok_ads', label: 'TikTok ads', group: 'ads', format: 'json',
    help: 'TikTok Business API app and an access token from an advertiser authorization.',
    fields: [
      f('app_id', 'App id', 'id', true, 'TikTok for Business developer portal, your app.'),
      f('secret', 'App secret', 'secret', true, 'Same page as the app id.'),
      f('access_token', 'Access token', 'secret', true, 'Made from the auth_code after an advertiser admin authorizes the app. The code lasts one hour and works once.'),
      f('advertiser_id', 'Advertiser id', 'id', true, 'The TikTok Ads account id.'),
    ],
  },
  {
    id: 'x_ads', label: 'X ads', group: 'ads', format: 'json',
    help: 'X app (OAuth 2.0) and a refresh token from a user who has access to the ad account. Tokens renew themselves; the server saves each new one.', fields: X_FIELDS,
  },
  {
    id: 'x_sandbox', label: 'X ads (sandbox, test only)', group: 'ads', format: 'json',
    help: 'Same shape as X ads, with the X sandbox keys. Never put production keys here.', fields: X_FIELDS,
  },
  {
    id: 'amazon_ads', label: 'Amazon ads', group: 'ads', format: 'json',
    help: 'Only needed if Amazon ads are turned on. Login with Amazon app and a refresh token.',
    fields: [
      f('client_id', 'Login with Amazon client id', 'id', true, 'Login with Amazon console, your security profile.'),
      f('client_secret', 'Login with Amazon client secret', 'secret', true, 'Same page as the client id.'),
      f('refresh_token', 'Refresh token', 'secret', true, 'From the Amazon Ads authorization step.'),
      f('profile_id', 'Profile id', 'id', true, 'The Amazon Ads profile id (see the Check result for the profiles this token can see).'),
    ],
  },
  {
    id: 'meta_publisher', label: 'Meta posting (Facebook Page, Instagram)', group: 'publisher', format: 'plain',
    help: 'The token the Channel Publisher uses for organic posts. Not for ads.',
    fields: [f('token', 'System user token', 'secret', true, 'Business Settings, System users, Generate token. See docs/meta-setup.md.')],
  },
  {
    id: 'youtube_oauth', label: 'YouTube analytics (read only)', group: 'publisher', format: 'json',
    help: 'Read-only OAuth for the measurement collector. Scope yt-analytics.readonly.',
    fields: [
      f('client_id', 'OAuth client id', 'id', true, 'Google Cloud console, APIs and services, Credentials.'),
      f('client_secret', 'OAuth client secret', 'secret', true, 'Same page as the client id.'),
      f('refresh_token', 'Refresh token', 'secret', true, 'From a consent step with the yt-analytics.readonly scope.'),
    ],
  },
];

export const channelById = (id: string): ChannelDef | undefined => CHANNELS.find((c) => c.id === id);

/** Longest value accepted in one field. A private key or token is far shorter. */
export const MAX_VALUE = 4096;
