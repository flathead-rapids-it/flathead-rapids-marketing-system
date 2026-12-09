// Objective templates. Code, not a table: picking one fills the type and the default KPIs, and every default can be
// edited or removed. No targets are set by a template (targets are optional).

export interface KpiDraft {
  metric: string;
  label: string;
  source: 'meta_insights' | 'signup_events';
  target_value?: number | null;
  target_by?: string | null;
  period?: 'objective' | 'week' | 'month';
  is_primary?: boolean;
}

export interface Template {
  key: string;
  label: string;
  objective_type: 'awareness' | 'signups' | 'engagement' | 'event' | 'custom';
  hint: string;
  ongoing: boolean;
  kpis: KpiDraft[];
}

export const TEMPLATES: Template[] = [
  {
    key: 'mindshare', label: 'Increase mindshare', objective_type: 'awareness', ongoing: true,
    hint: 'Get more people to see and notice the club.',
    kpis: [
      { metric: 'reach', label: 'Reach', source: 'meta_insights', is_primary: true },
      { metric: 'views', label: 'Views', source: 'meta_insights' },
      { metric: 'likes', label: 'Likes', source: 'meta_insights' },
    ],
  },
  {
    key: 'signups', label: 'Drive signups', objective_type: 'signups', ongoing: false,
    hint: 'Drive signups for a program, for example the 2027 Spring competitive program assessments.',
    kpis: [
      { metric: 'signups', label: 'Signups', source: 'signup_events', is_primary: true },
      { metric: 'link_clicks', label: 'Link clicks', source: 'meta_insights' },
    ],
  },
  {
    key: 'engagement', label: 'Grow engagement', objective_type: 'engagement', ongoing: true,
    hint: 'Get people to like, comment, share and save.',
    kpis: [
      { metric: 'likes', label: 'Likes', source: 'meta_insights', is_primary: true },
      { metric: 'comments', label: 'Comments', source: 'meta_insights' },
      { metric: 'shares', label: 'Shares', source: 'meta_insights' },
      { metric: 'saves', label: 'Saves', source: 'meta_insights' },
    ],
  },
  {
    key: 'event', label: 'Fill an event', objective_type: 'event', ongoing: false,
    hint: 'Get people to sign up for a tournament or a club event.',
    kpis: [
      { metric: 'signups', label: 'Signups', source: 'signup_events', is_primary: true },
      { metric: 'reach', label: 'Reach', source: 'meta_insights' },
      { metric: 'link_clicks', label: 'Link clicks', source: 'meta_insights' },
    ],
  },
  { key: 'custom', label: 'Custom', objective_type: 'custom', ongoing: true, hint: 'Pick your own KPIs.', kpis: [] },
];

export const OBJECTIVE_TYPES = TEMPLATES.map((t) => t.objective_type);
