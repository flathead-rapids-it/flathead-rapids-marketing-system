// Delivers a one-time code. The router takes a Sender, so tests use a fake and nothing real is sent.
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { PinpointSMSVoiceV2Client, SendTextMessageCommand } from '@aws-sdk/client-pinpoint-sms-voice-v2';
import type { ContactKind } from './identity.js';

export type Sender = (kind: ContactKind, to: string, code: string) => Promise<void>;

/** Why a send could not be tried. Maps to a 503 "not available" answer, never logs the contact. */
export class SenderNotConfigured extends Error {}

export function awsSender(env: NodeJS.ProcessEnv = process.env): Sender {
  const region = env.AWS_REGION;
  const ses = new SESv2Client({ region });
  const sms = new PinpointSMSVoiceV2Client({ region });
  return async (kind, to, code) => {
    if (kind === 'email') {
      if (!env.UPLOAD_FROM_EMAIL) throw new SenderNotConfigured('email sender not set');
      await ses.send(
        new SendEmailCommand({
          FromEmailAddress: env.UPLOAD_FROM_EMAIL,
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: {
              Subject: { Data: 'Your Flathead Rapids upload code' },
              Body: {
                Text: {
                  Data: `Your code is ${code}. It works for 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
                },
              },
            },
          },
        })
      );
      return;
    }
    if (env.SMS_ENABLED !== 'true') throw new SenderNotConfigured('sms off');
    await sms.send(
      new SendTextMessageCommand({
        DestinationPhoneNumber: to,
        OriginationIdentity: env.SMS_ORIGINATION_IDENTITY || undefined,
        MessageBody: `Flathead Rapids upload code: ${code}. It works for 10 minutes.`,
        MessageType: 'TRANSACTIONAL',
      })
    );
  };
}
