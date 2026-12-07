// Delivers a one-time code. The router takes a Sender, so tests use a fake and nothing real is sent.
import { SESv2Client, SendEmailCommand, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { PinpointSMSVoiceV2Client, SendTextMessageCommand } from '@aws-sdk/client-pinpoint-sms-voice-v2';
import type { ContactKind } from './identity.js';

export type Sender = (kind: ContactKind, to: string, code: string) => Promise<void>;

/** Why a send could not be tried. Maps to a 503 "not available" answer, never logs the contact. */
export class SenderNotConfigured extends Error {}

/** Builds the code email: a named From, the code in the subject, and matching text and HTML parts.
 * Transactional one-time code, so no List-Unsubscribe header (that is for bulk mail). */
export function buildCodeEmail(env: NodeJS.ProcessEnv, to: string, code: string): SendEmailCommandInput {
  const from = env.UPLOAD_FROM_EMAIL as string;
  const replyTo = env.UPLOAD_REPLY_TO || 'it@flatheadrapids.com';
  const text =
    `Your Flathead Rapids upload code is ${code}.\n\n` +
    `Type it on the upload page to continue. It works for 10 minutes.\n\n` +
    `You got this because someone asked to upload photos or videos at upload.flatheadrapids.com with this address. ` +
    `If that was not you, you can ignore this email.\n\nFlathead Rapids`;
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;color:#111">` +
    `<p>Your Flathead Rapids upload code is:</p>` +
    `<p style="font-size:28px;font-weight:bold;letter-spacing:4px;margin:8px 0">${code}</p>` +
    `<p>Type it on the upload page to continue. It works for 10 minutes.</p>` +
    `<p style="color:#555;font-size:14px">You got this because someone asked to upload photos or videos at upload.flatheadrapids.com with this address. If that was not you, you can ignore this email.</p>` +
    `<p style="color:#555;font-size:14px">Flathead Rapids</p></div>`;
  return {
    FromEmailAddress: from.includes('<') ? from : `Flathead Rapids Uploads <${from}>`,
    ReplyToAddresses: [replyTo],
    Destination: { ToAddresses: [to] },
    Content: {
      Simple: {
        Subject: { Data: `${code} is your Flathead Rapids upload code`, Charset: 'UTF-8' },
        Body: { Text: { Data: text, Charset: 'UTF-8' }, Html: { Data: html, Charset: 'UTF-8' } },
      },
    },
  };
}

export function awsSender(env: NodeJS.ProcessEnv = process.env): Sender {
  const region = env.AWS_REGION;
  const ses = new SESv2Client({ region });
  const sms = new PinpointSMSVoiceV2Client({ region });
  return async (kind, to, code) => {
    if (kind === 'email') {
      if (!env.UPLOAD_FROM_EMAIL) throw new SenderNotConfigured('email sender not set');
      await ses.send(new SendEmailCommand(buildCodeEmail(env, to, code)));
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
