// The Publisher owns published_posts; the Planner only reads it (history and Today). Tests make a small copy.
export const PUBLISHED_POSTS_SQL = `CREATE TABLE IF NOT EXISTS published_posts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id UUID NOT NULL, post_id UUID, channel TEXT NOT NULL, status TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
