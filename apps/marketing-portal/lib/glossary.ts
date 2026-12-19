// Help text for every metric on the Measure pages, keyed by metric id (services/10-analytics/src/registry/metrics.json).
// Written for a youth soccer club marketer. A test fails when a registry metric has no entry here.
// Platform notes ("note") are only for metrics whose meaning differs by platform.

export type MetricHelp = { means: string; matters: string; influence: string; note?: string };

const BASE: Record<string, MetricHelp> = {
  impressions: {
    means: 'How many times your post appeared on a screen. If one person sees it three times, that counts three.',
    matters: 'It shows how much room your post took up in people\'s feeds. It is the base for rates like click-through.',
    influence: 'Post when your followers are online, post more often, use Reels, and promote the post later with paid ads.',
    note: 'Meta stopped reporting impressions: Instagram for posts made after 2 July 2024, Facebook Page and post impressions from 15 November 2025. Both now report "views". Impressions count every showing; reach counts each person once.',
  },
  views: {
    means: 'How many times your post or video was played or shown. Repeat views by the same person count.',
    matters: 'It is the main "did anyone see this" number. Compare it between posts to see which ideas get attention.',
    influence: 'Open with a strong first second, keep videos short, use faces and action, add captions, and post at busy hours.',
    note: 'Each platform counts a "view" differently. Instagram and Facebook count a play or an on-screen showing. YouTube counts a play of a few seconds. TikTok counts any play start. So do not compare views across platforms as if they were the same thing.',
  },
  video_views: {
    means: 'Plays of a video that lasted at least a set number of seconds (for example 3 seconds or 15 seconds).',
    matters: 'It filters out people who scrolled past. It is closer to "someone actually watched".',
    influence: 'Hook people in the first 3 seconds, cut slow parts, and keep the video as short as the story allows.',
    note: 'The number of seconds depends on the platform and is shown with the number. Do not add video views with different thresholds.',
  },
  reach: {
    means: 'How many different people saw your post. One person counts once, however often they saw it.',
    matters: 'It is your real audience size for a post. Reach tells you how many families you touched.',
    influence: 'Get people to share and save the post, use Reels, tag partners and the club page, and post when followers are online.',
    note: 'Reach of the page: one number Meta counts for the chosen 7 or 28 days, so each person counts once. Reach of single posts cannot be added up, because the same person may have seen both, so no total over posts is shown. Facebook and Instagram are counted apart, since one person can be on both. Meta marks reach as an estimate.',
  },
  signups: {
    means: 'How many people signed up. It is a count that staff type in, with where it came from (by hand for now).',
    matters: 'It is the result the club wants from a signup objective. Reach and likes only matter if they lead to signups.',
    influence: 'Put a clear link in the post and the bio, use the tracked link on each post, remind people before the deadline, and enter the count every few days.',
    note: 'Only counts are kept. No names, emails or ages are stored here.',
  },
  frequency: {
    means: 'On average, how many times each person saw it. It is impressions divided by reach.',
    matters: 'A low number means few repeat looks. A very high number in paid ads means people may be tired of seeing it.',
    influence: 'For paid ads, widen the audience or rotate new pictures when the number climbs. For organic posts it mostly rises when a post is shared often.',
  },
  likes: {
    means: 'How many people tapped like or a reaction on your post.',
    matters: 'It is the quickest sign that people enjoyed the post. It is a weak sign of action, so look at saves, shares and clicks too.',
    influence: 'Post real moments: players, goals, celebrations. Ask a simple question or ask people to tag a teammate.',
    note: 'On Facebook, likes include all reaction types (love, wow and so on) when the platform sends them as one number.',
  },
  dislikes: {
    means: 'How many people gave the video a thumbs down.',
    matters: 'A rise can mean the video misled people or was not what they expected.',
    influence: 'Make the title and first seconds match what the video really shows.',
    note: 'Only YouTube reports this. Other platforms show "—".',
  },
  comments: {
    means: 'How many comments or replies people wrote on your post.',
    matters: 'Comments show real interest, and many platforms show a post more widely when people talk about it.',
    influence: 'End with a question, run a "caption this" or "pick the player of the week" post, and reply to comments quickly.',
  },
  shares: {
    means: 'How many times people sent your post to someone else or posted it themselves.',
    matters: 'Shares carry your post to people who do not follow you yet. This is how a club reaches new families.',
    influence: 'Post things parents want to pass on: schedules, tryout dates, team wins, useful tips. Say "share with a friend" when it fits.',
    note: 'Each platform decides what counts as a share, so compare shares within one platform.',
  },
  reposts: {
    means: 'How many times people re-posted your post to their own followers.',
    matters: 'Like shares, it spreads your post to new people.',
    influence: 'Make content that is easy to repost: a clear message, a good photo, a short video.',
    note: 'Not every platform has reposts. Where it is missing you will see "—".',
  },
  quotes: {
    means: 'How many times people re-posted your post with their own comment added.',
    matters: 'A quote means someone cared enough to add their own words. It often brings new followers.',
    influence: 'Post opinions or news that people want to react to, and thank people who quote you.',
    note: 'Only some platforms (such as X and Threads) have quotes.',
  },
  saves: {
    means: 'How many people saved or bookmarked your post to look at later.',
    matters: 'A save says "this is useful". Platforms treat saves as a strong sign of quality.',
    influence: 'Post things to come back to: schedules, registration steps, drills, checklists, and what to bring to a game.',
  },
  clicks: {
    means: 'All clicks and taps on your post: links, the profile name, photos and "see more".',
    matters: 'It shows how many people took any step beyond just looking.',
    influence: 'Give people a clear reason to tap: "Details in the link", a button, or a clear call to action.',
    note: 'Platforms count different things as a click. Use link clicks when you want people to visit your site.',
  },
  link_clicks: {
    means: 'How many times people tapped a link in your post that leads away from the platform, for example to your sign-up page.',
    matters: 'This is the number closest to families joining. It tells you whether posts bring people to your website.',
    influence: 'Put one clear link and one clear ask in the post, say what the person gets, and tell people where the link is.',
    note: 'Instagram does not give link clicks for feed posts, so this can show "—". Use a tracked link to count them yourself.',
  },
  profile_visits: {
    means: 'How many times people opened your profile or Page after seeing your post or account.',
    matters: 'It shows who got curious about the club. Visits often come before a follow or a sign-up.',
    influence: 'Keep the profile picture, bio and link current, and say "see our page for more" in posts.',
  },
  engaged_accounts: {
    means: 'How many different accounts did something with your content: like, comment, share, save and so on.',
    matters: 'It counts people, not actions, so one very active fan does not inflate it.',
    influence: 'Reach more people with content that invites action, and reply to people so they come back.',
    note: 'Instagram reports this for the whole account over a period, not for each post.',
  },
  follows: {
    means: 'How many people followed your account in the period.',
    matters: 'Followers are your free audience for every future post.',
    influence: 'Post often, show what makes the club special, use Reels to reach new people, and ask people to follow at events.',
    note: 'Some platforms attribute follows to a single post. Others only report them for the whole account.',
  },
  unfollows: {
    means: 'How many people stopped following or unsubscribed.',
    matters: 'A spike can mean you posted too often or posted something off-topic.',
    influence: 'Keep posts relevant to families, avoid long gaps then bursts, and check what you posted on the day of a spike.',
  },
  followers: {
    means: 'How many people follow the account at that moment.',
    matters: 'It is your standing audience. The trend matters more than the exact figure.',
    influence: 'Grow it with steady, useful posts, Reels, partner shout-outs and invitations at games.',
    note: 'This is a snapshot, so it is not added over days. It shows the latest value.',
  },
  watch_time_s: {
    means: 'The total time people spent watching your video, added up over everyone.',
    matters: 'Platforms favor videos people keep watching. Long total watch time usually means the video is working.',
    influence: 'Tell a clear story, keep a steady pace, cut the dull parts and add captions so it works without sound.',
  },
  avg_watch_time_s: {
    means: 'On average, how long one play of your video lasted.',
    matters: 'It tells you how soon people leave. Compare it with the length of the video.',
    influence: 'Put the best moment first, trim the start, and shorten the video if most people leave early.',
  },
  avg_watch_pct: {
    means: 'On average, the share of the video that people watched.',
    matters: 'It lets you compare short and long videos fairly. Higher is better.',
    influence: 'Make videos shorter, move the payoff earlier and avoid slow intros.',
    note: 'Only YouTube reports this. Other platforms show "—".',
  },
  completions: {
    means: 'How many plays reached a set point in the video, such as the end.',
    matters: 'It shows whether the whole story held people.',
    influence: 'Keep videos tight, end on a clear moment, and avoid a long outro.',
    note: 'The point (for example 25% or 100%) is shown with the number.',
  },
  skip_rate: {
    means: 'The share of plays where the person left within the first 3 seconds.',
    matters: 'A high number means the opening did not hook people. Lower is better.',
    influence: 'Start with action or a face, show the best shot first, and drop slow title cards.',
    note: 'Only Instagram reports this, and only for Reels.',
  },
  interactions_std: {
    means: 'Our own total: likes + comments + shares + saves + reposts + quotes. A part a platform does not report is left out.',
    matters: 'One simple "did people respond" number that works the same on every platform. It also drives the engagement rate.',
    influence: 'Everything that raises likes, comments, shares and saves raises it. Ask for a comment, post useful or fun content.',
    note: 'Link clicks and profile visits are not included. Platforms that miss a part (for example no saves) have a smaller total, so compare within one platform.',
  },
  sends: {
    means: 'How many emails or texts were handed to the sending service.',
    matters: 'It is the size of the mailing before anything is lost on the way.',
    influence: 'Keep your list clean and send to people who asked to hear from you.',
    note: 'Email and SMS only.',
  },
  delivered: {
    means: 'How many emails or texts the receiver accepted.',
    matters: 'A message that is not delivered cannot work. The gap between sends and delivered shows list problems.',
    influence: 'Remove old addresses and numbers, and ask people to confirm sign-ups.',
    note: 'Email and SMS only.',
  },
  bounces: {
    means: 'How many messages were refused or dropped, for example a wrong address.',
    matters: 'Many bounces hurt your sender reputation, and then more mail lands in spam.',
    influence: 'Remove addresses that bounce and check new addresses at sign-up.',
    note: 'Email and SMS only.',
  },
  opens: {
    means: 'How many times emails were opened, counted by a tiny hidden picture.',
    matters: 'It hints at how good your subject line is.',
    influence: 'Write a short, clear subject line and send at a steady time.',
    note: 'Mail apps often open emails on their own, so this number runs high. Treat it as a rough hint, not a count of people.',
  },
  unique_opens: {
    means: 'How many different people opened an email.',
    matters: 'It is a fairer number than opens because each person counts once.',
    influence: 'Better subject lines, a name families know as sender, and a steady schedule.',
    note: 'Still a rough hint: mail apps can open mail for the person.',
  },
  unique_clicks: {
    means: 'How many different people clicked a link in an email.',
    matters: 'It shows who acted on the email, not just who opened it.',
    influence: 'Use one clear button, put it near the top, and say exactly what happens next.',
  },
  complaints: {
    means: 'How many people marked an email as spam.',
    matters: 'Even a few complaints can send your mail to spam folders.',
    influence: 'Only mail people who signed up, make unsubscribing easy and keep the mailing relevant.',
    note: 'Email only.',
  },
  spend: {
    means: 'Money spent on paid ads, in the currency shown.',
    matters: 'It is the cost side of every paid result. Watch it against clicks and sign-ups.',
    influence: 'Set a daily budget, stop ads that do not perform, and put more money behind ads that do.',
    note: 'Paid ads only. Amounts in different currencies are not added.',
  },
  conversions: {
    means: 'How many times someone did what you wanted after seeing the post or ad, such as signing up.',
    matters: 'This is the result that counts. It shows whether marketing brings families in.',
    influence: 'Make the sign-up page simple and quick on a phone, and make the post promise the same thing the page delivers.',
    note: 'Each platform counts within its own time window after the click or view. Numbers from two platforms can overlap.',
  },
  conversion_value: {
    means: 'The money value of the conversions, for example registration fees.',
    matters: 'It shows what the results are worth, so you can compare with spend.',
    influence: 'Send people to the offer that matters most, and promote higher-value programs.',
    note: 'Paid ads and tracked sign-ups only.',
  },
  budget: {
    means: 'The money you allowed an ad to spend, per day or in total.',
    matters: 'It caps your cost. Compare it with spend to see whether the ad is using it all.',
    influence: 'Raise it for ads that work and lower it for ads that do not.',
    note: 'Paid ads only.',
  },
  viewable_impressions: {
    means: 'Ad showings that met the "was it really on screen" standard, for example half the ad visible for one second.',
    matters: 'You pay for showings, but a showing nobody could see is wasted.',
    influence: 'Choose placements and formats that appear high on the page and avoid ones that load below the fold.',
    note: 'Paid display and video ads only. Compare with measurable impressions.',
  },
  measurable_impressions: {
    means: 'Ad showings where the platform could check whether the ad was visible.',
    matters: 'It is the base for viewability: viewable divided by measurable.',
    influence: 'It is mostly set by where the ad runs. Pick placements that report visibility.',
    note: 'Paid display and video ads only.',
  },
  // Not in the registry: shown on the cards, computed when read.
  engagement_rate: {
    means: 'Interactions divided by reach (or by views when reach is not available), as a percent.',
    matters: 'It tells how well a post held people, whatever its size. A small post can beat a big one.',
    influence: 'Make the post relevant and personal, ask a question, and use real photos and video of your players.',
    note: 'The card says "by reach" or "by views". Only compare numbers with the same basis.',
  },
  net_follows: {
    means: 'New followers minus people who left, in the chosen days.',
    matters: 'It shows whether your audience is growing or shrinking.',
    influence: 'Post steadily, use Reels to reach new people, and ask for follows at games and sign-ups.',
    note: 'Some platforms do not report follows per day, so this can show "—".',
  },
};


// Two more terms staff see by these names.
BASE.plays = {
  means: 'How many times a video or Reel started playing. Replays count again.',
  matters: 'It tells you how many times the video was picked up. Compare it with watch time to see whether people stayed.',
  influence: 'Open with action or a face, keep it short, add captions, and post when families are online.',
  note: 'Instagram and Facebook call this "views". Use Views when you compare with other numbers.',
};
BASE.reach_per_post = {
  means: 'How many people a typical post reached. It is the middle post: half of your posts reached more, half reached fewer.',
  matters: 'It shows what one post usually earns, so you can tell a normal post from a winner. A single huge post does not distort it, the way an average would.',
  influence: 'Copy what your best posts do (format, first second, who is in it), post when followers are online, and ask people to share. Reels often reach people who do not follow you yet.',
  note: 'We never add the reach of posts into a total, because the same person may have seen several. Posts under 48 hours old are still being counted by Meta.',
};
BASE.reach_split = {
  means: 'Of the people Instagram says saw our posts in these days, how many already follow us (Followers) and how many do not (New people).',
  matters: 'New people are families who have not found us yet. A high share of Followers means we mostly talk to people who already know us. A growing share of New people means we are being found.',
  influence: 'Reels, tags and shares reach New people. Posts made for people who already follow (behind the scenes, club news) reach Followers. Mix both, and watch which share grows.',
  note: 'Instagram only. Facebook does not give reach split this way: its follower split exists for views, not reach, so we show none for Facebook.',
};
BASE.reach_rate = {
  means: 'People reached in the chosen days, divided by the followers we have. 20% means the reach was one fifth the size of the audience.',
  matters: 'It lets you compare Facebook and Instagram, and this month with last month, even when the audience grew. Over 100% means we reached more people than follow us.',
  influence: 'Raise reach with Reels, shares and good posting times, or lift the rate by posting more often. Growing followers alone lowers the rate unless reach grows too.',
  note: 'This is a ratio of two numbers, not a count of people. We never add Facebook and Instagram together.',
};
BASE.watch_time = {
  means: 'The total time people spent watching a video, added up over everyone.',
  matters: 'Platforms favor videos people keep watching. Long total watch time usually means the video works.',
  influence: 'Tell a clear story, keep a steady pace, cut the dull parts and add captions so it works without sound.',
};

const IG = 'https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights';
const FB_CHANGELOG = 'https://developers.facebook.com/documentation/pages-api/changelog';
const FB_BLOG = 'https://developers.facebook.com/blog/post/2025/08/15/page-insights-api-updates/';
const IG_USER = 'https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights';
const FB_PAGE_INSIGHTS = 'https://developers.facebook.com/docs/graph-api/reference/page/insights/';
const FB_DEPRECATED = 'https://developers.facebook.com/docs/platforminsights/page/deprecated-metrics/';

/**
 * How well a term was checked against Meta's current documentation (2026-12-09).
 * verified: Meta's page defines the metric. partly: Meta defines it for one platform only. not verified: no Meta page found, or the term
 * is not a Meta metric (YouTube, email, ads, our own numbers). Never read "not verified" as "wrong".
 */
export type Check = 'verified' | 'partly verified' | 'not verified';
export type Term = MetricHelp & { label: string; platforms: string; source: string[]; check: Check; checkNote: string };

const META: Record<string, { label: string; platforms: string; source: string[]; check: Check; checkNote: string }> = {
  impressions: { label: 'Impressions', platforms: 'Facebook, Instagram (old posts), paid ads', source: [IG, FB_CHANGELOG, FB_BLOG], check: 'verified', checkNote: 'Meta: Instagram impressions ended for posts after 2 July 2024; Facebook Page and post impressions ended 15 November 2025 and "views" replaces them.' },
  views: { label: 'Views', platforms: 'Instagram, Facebook', source: [IG, FB_BLOG, FB_DEPRECATED], check: 'verified', checkNote: 'Instagram: times the media was played. Facebook: post_media_view replaces post_impressions. The Instagram page marks views as "in development".' },
  video_views: { label: 'Video views', platforms: 'YouTube, Facebook (older)', source: [], check: 'not verified', checkNote: 'No current Meta page found for the threshold version.' },
  plays: { label: 'Plays', platforms: 'Instagram, Facebook, YouTube, TikTok', source: [IG], check: 'partly verified', checkNote: 'Instagram defines views as plays. Other platforms were not checked.' },
  reach: { label: 'Reach', platforms: 'Instagram, Facebook', source: [IG, IG_USER, FB_PAGE_INSIGHTS, FB_DEPRECATED], check: 'verified', checkNote: 'Instagram: unique accounts that saw it at least once, an estimate; the account number can be asked for a date range. Facebook: post_total_media_view_unique (posts) and page_total_media_view_unique (Page, day, week or 28 days) replace the old impressions_unique names.' },
  reach_per_post: { label: 'Typical reach per post', platforms: 'Instagram, Facebook', source: [IG, FB_BLOG], check: 'partly verified', checkNote: 'Built from the per-post reach Meta gives for each post. The median and the grouping are our own arithmetic.' },
  reach_split: { label: 'Followers / New people', platforms: 'Instagram', source: [IG_USER], check: 'verified', checkNote: 'Instagram account insights: reach with breakdown follow_type (FOLLOWER, NON_FOLLOWER, UNKNOWN), total_value. Facebook has is_from_followers on views only (page_media_view).' },
  reach_rate: { label: 'Reach rate', platforms: 'Instagram, Facebook', source: [IG_USER, FB_PAGE_INSIGHTS], check: 'partly verified', checkNote: 'Our own ratio: Meta reach for the days divided by followers_count read once a day. The two numbers can be read on different days.' },
  frequency: { label: 'Frequency', platforms: 'Paid ads', source: [], check: 'not verified', checkNote: 'Our own ratio (impressions divided by reach). Meta no longer reports impressions for organic posts.' },
  likes: { label: 'Likes', platforms: 'Instagram, Facebook', source: [IG], check: 'partly verified', checkNote: 'Instagram defines likes. The Facebook reaction total is our own sum of reaction types.' },
  dislikes: { label: 'Dislikes', platforms: 'YouTube', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  comments: { label: 'Comments', platforms: 'Instagram, Facebook', source: [IG], check: 'partly verified', checkNote: 'Instagram defines comments. Facebook was not checked.' },
  shares: { label: 'Shares', platforms: 'Instagram, Facebook', source: [IG], check: 'partly verified', checkNote: 'Instagram says only "number of shares". Facebook was not checked.' },
  reposts: { label: 'Reposts', platforms: 'Instagram, X, Threads', source: [IG], check: 'verified', checkNote: 'Instagram: reposts minus deleted reposts.' },
  quotes: { label: 'Quotes', platforms: 'X, Threads', source: [], check: 'not verified', checkNote: 'Not a Meta metric we use.' },
  saves: { label: 'Saves', platforms: 'Instagram', source: [IG], check: 'verified', checkNote: 'Instagram metric "saved": times the media was saved.' },
  clicks: { label: 'Clicks', platforms: 'Facebook', source: [], check: 'not verified', checkNote: 'Our sum of Facebook click types. Not checked against a Meta page.' },
  link_clicks: { label: 'Link clicks', platforms: 'Instagram stories, email, tracked links', source: [IG], check: 'partly verified', checkNote: 'Meta defines link_clicks for stories only. Feed posts and Reels have none, so use a tracked link.' },
  profile_visits: { label: 'Profile visits', platforms: 'Instagram', source: [IG], check: 'verified', checkNote: 'Instagram: times the profile was visited.' },
  engaged_accounts: { label: 'Engaged accounts', platforms: 'Instagram', source: [], check: 'not verified', checkNote: 'Not found on the Instagram media insights page.' },
  follows: { label: 'Follows', platforms: 'Instagram, Facebook, YouTube', source: [IG], check: 'partly verified', checkNote: 'Instagram lists follows for posts and stories. Per-post attribution is not explained, so treat it as a hint.' },
  unfollows: { label: 'Unfollows', platforms: 'Instagram, YouTube', source: [], check: 'not verified', checkNote: 'Not checked.' },
  followers: { label: 'Followers', platforms: 'Instagram, Facebook, YouTube', source: [FB_CHANGELOG, FB_PAGE_INSIGHTS], check: 'partly verified', checkNote: 'Instagram and Facebook: the followers_count field on the account or Page, read once a day by us. Facebook also has page_follows (followers over the Page life) for past days. Meta ended Facebook page_fans on 15 November 2025. Instagram gives no totals for past days, so its history starts the day we first read it.' },
  watch_time_s: { label: 'Watch time', platforms: 'Instagram Reels, Facebook Reels, YouTube', source: [IG], check: 'partly verified', checkNote: 'Instagram: ig_reels_video_view_total_time, marked in development. Unit (ms) not yet confirmed on a live Reel.' },
  watch_time: { label: 'Watch time', platforms: 'Instagram Reels, Facebook Reels, YouTube', source: [IG], check: 'partly verified', checkNote: 'Same as the Watch time number: Instagram marks it in development.' },
  avg_watch_time_s: { label: 'Average watch time', platforms: 'Instagram Reels, Facebook, YouTube', source: [IG], check: 'verified', checkNote: 'Instagram: ig_reels_avg_watch_time, the average time spent playing the reel.' },
  avg_watch_pct: { label: 'Average % watched', platforms: 'YouTube', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  completions: { label: 'Completions', platforms: 'YouTube, Facebook', source: [], check: 'not verified', checkNote: 'Not checked.' },
  skip_rate: { label: 'Skip rate', platforms: 'Instagram Reels', source: [IG], check: 'verified', checkNote: 'Instagram: share of views that skipped in the first 3 seconds, an estimate, in development.' },
  interactions_std: { label: 'Interactions', platforms: 'All, our own total', source: [IG], check: 'partly verified', checkNote: 'Instagram total_interactions is likes, saves, comments and shares. Ours also adds reposts and quotes where a platform has them.' },
  sends: { label: 'Sends', platforms: 'Email, SMS', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  delivered: { label: 'Delivered', platforms: 'Email, SMS', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  bounces: { label: 'Bounces', platforms: 'Email, SMS', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  opens: { label: 'Opens', platforms: 'Email', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  unique_opens: { label: 'Unique opens', platforms: 'Email', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  unique_clicks: { label: 'Unique clicks', platforms: 'Email', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  complaints: { label: 'Complaints', platforms: 'Email', source: [], check: 'not verified', checkNote: 'Not a Meta metric.' },
  spend: { label: 'Spend', platforms: 'Paid ads', source: [], check: 'not verified', checkNote: 'Paid ads are not built yet.' },
  conversions: { label: 'Conversions', platforms: 'Paid ads, tracked links', source: [], check: 'not verified', checkNote: 'Paid ads are not built yet.' },
  conversion_value: { label: 'Conversion value', platforms: 'Paid ads', source: [], check: 'not verified', checkNote: 'Paid ads are not built yet.' },
  budget: { label: 'Budget', platforms: 'Paid ads', source: [], check: 'not verified', checkNote: 'Paid ads are not built yet.' },
  viewable_impressions: { label: 'Viewable impressions', platforms: 'Paid display and video ads', source: [], check: 'not verified', checkNote: 'Paid ads are not built yet.' },
  measurable_impressions: { label: 'Measurable impressions', platforms: 'Paid display and video ads', source: [], check: 'not verified', checkNote: 'Paid ads are not built yet.' },
  signups: { label: 'Signups', platforms: 'Typed in by staff', source: [], check: 'not verified', checkNote: 'Our own count. No platform reports it.' },
  engagement_rate: { label: 'Engagement rate', platforms: 'All, our own ratio', source: [], check: 'not verified', checkNote: 'Our own ratio: interactions divided by reach (or by views).' },
  net_follows: { label: 'Net follows', platforms: 'All, our own number', source: [], check: 'not verified', checkNote: 'Our own: follows minus unfollows.' },
};

/** The one glossary: every metric term the portal shows, with meaning, why it matters, how to move it, the platform and the source. */
export const GLOSSARY: Record<string, Term> = Object.fromEntries(Object.entries(BASE).map(([id, h]) => [id, { ...h, ...META[id] }]));

/** The entry for a metric id, or null when there is none (the info icon then stays hidden). */
export const helpFor = (metric: string): Term | null => GLOSSARY[metric] ?? null;

/**
 * Words for the Schedule and Post now boxes. One verb per action, sentence case.
 * Practice is the default; a real post is always its own named step and its own confirm.
 */
export const PUBLISH_COPY = {
  scheduleBtn: 'Schedule…',
  changeBtn: 'Change time',
  cancelBtn: 'Cancel schedule',
  saveNewTime: 'Save new time',
  schedulePractice: 'Schedule a practice run',
  scheduleReal: 'Schedule a real post',
  postNowPractice: 'Practice post now',
  postNowReal: 'Post for real now…',
  switchToReal: 'Post for real instead…',
  backToPractice: 'Back to practice',
  practiceDefault: 'Practice is on. Nothing is posted until you switch to a real post.',
  practiceOne: 'Practice: nothing is posted.',
  approveFirst: 'Approve first. Then you can schedule.',
  noRowsYet: 'Not scheduled yet.',
  calendarFail: 'Could not load the calendar. You can still pick a time.',
  noFreeSlot: 'No free hour in the next 14 days. Pick a time yourself.',
  noCalendar: 'Could not read the calendar, so no free time was found. Pick a time yourself.',
  tooSoon: 'That time is too soon. Pick a later time.',
  scheduleFail: 'Could not schedule. Nothing was posted. Try again.',
  cancelFail: 'Could not cancel. The time is unchanged. Try again.',
  postFail: 'Could not post. Nothing was posted. Try again.',
  switchTitle: 'Switch to a real post?',
  switchBody: 'Type LIVE to switch.',
  switchConfirm: 'Switch to real',
} as const;
