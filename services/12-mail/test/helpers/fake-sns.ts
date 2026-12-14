// Builders for SES event notifications as they arrive through SNS and SQS (M9 and later).
// Shapes follow the SES event publishing format: an SQS record whose body is an SNS envelope whose Message is the SES event.
//   const rec = sqsRecord(sesBounce({ messageId: 'fake-ses-000001', to: ['joey.doe@example.com'] }));
//   await handler({ Records: [rec] })
// Delivery order and duplicates are the test's job: call the builders in any order and repeat them.

let n = 0;
const iso = (t?: string | number) => new Date(t ?? Date.UTC(2026, 11, 13, 12, 0, 0)).toISOString();

interface Common { messageId: string; to?: string[]; at?: string | number; tags?: Record<string, string[]> }

function mail({ messageId, to = ['joey.doe@example.com'], at, tags = {} }: Common) {
  return { timestamp: iso(at), messageId, source: 'news@example.com', destination: to, tags };
}

export const sesDelivery = (c: Common) => ({
  eventType: 'Delivery', mail: mail(c),
  delivery: { timestamp: iso(c.at), recipients: c.to ?? ['joey.doe@example.com'], smtpResponse: '250 ok' },
});

export const sesBounce = (c: Common & { type?: 'Permanent' | 'Transient' | 'Undetermined'; subType?: string }) => ({
  eventType: 'Bounce', mail: mail(c),
  bounce: {
    bounceType: c.type ?? 'Permanent', bounceSubType: c.subType ?? 'General', timestamp: iso(c.at),
    bouncedRecipients: (c.to ?? ['joey.doe@example.com']).map((emailAddress) => ({ emailAddress })),
  },
});

export const sesComplaint = (c: Common & { feedbackType?: string }) => ({
  eventType: 'Complaint', mail: mail(c),
  complaint: {
    timestamp: iso(c.at), complaintFeedbackType: c.feedbackType ?? 'abuse',
    complainedRecipients: (c.to ?? ['joey.doe@example.com']).map((emailAddress) => ({ emailAddress })),
  },
});

export const sesOpen = (c: Common) => ({ eventType: 'Open', mail: mail(c), open: { timestamp: iso(c.at) } });
export const sesClick = (c: Common & { link?: string }) => ({ eventType: 'Click', mail: mail(c), click: { timestamp: iso(c.at), link: c.link ?? 'https://example.com/news' } });
export const sesReject = (c: Common) => ({ eventType: 'Reject', mail: mail(c), reject: { reason: 'Bad content' } });

/** The SNS envelope around an SES event (what lands in SQS when raw message delivery is off). */
export function snsEnvelope(message: unknown, topicArn = 'arn:aws:sns:us-east-2:000000000000:fake-mail-events') {
  return {
    Type: 'Notification', MessageId: `fake-sns-${++n}`, TopicArn: topicArn,
    Message: typeof message === 'string' ? message : JSON.stringify(message),
    Timestamp: iso(),
  };
}

/** One SQS record. `body` is a string on purpose: the worker must parse it and must survive bad JSON. */
export function sqsRecord(message: unknown, opts: { raw?: boolean; messageId?: string } = {}) {
  const body = opts.raw ? (typeof message === 'string' ? message : JSON.stringify(message)) : JSON.stringify(snsEnvelope(message));
  return { messageId: opts.messageId ?? `fake-sqs-${++n}`, receiptHandle: `rh-${n}`, body, attributes: {}, messageAttributes: {}, eventSource: 'aws:sqs' };
}

export const sqsBatch = (...records: ReturnType<typeof sqsRecord>[]) => ({ Records: records });
