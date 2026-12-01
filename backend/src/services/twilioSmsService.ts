/**
 * twilioSmsService.ts — emergency SMS through Twilio's Messages API.
 *
 * Why Twilio here: Twilio documents an "international route" to India that needs no DLT
 * registration (messages arrive from a Twilio-chosen number, not a branded sender ID). That makes
 * it practical for an academic project. Limits to know:
 *   • Trial accounts can only text numbers verified in the Twilio console (error 21608 otherwise)
 *     and Twilio prepends "Sent from your Twilio trial account".
 *   • Delivery on the international route is best-effort; carriers may filter some messages.
 *   • Shortened URLs are not allowed for India — we always send full links.
 *   • An emoji makes the text UCS-2, so it is split into 70-character segments (more trial credit).
 *
 * Env: SMS_PROVIDER=twilio, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
 *      TWILIO_FROM_NUMBER (E.164) or TWILIO_MESSAGING_SERVICE_SID,
 *      TWILIO_SMS_CALLBACK_URL (optional, https://<backend>/api/callbacks/twilio/sms),
 *      SMS_TEMPLATE (optional; variables {name} {time} {coords} {maps} {track}).
 */
import https from 'node:https';
import crypto from 'node:crypto';

export class TwilioOutcomeUnknownError extends Error {
  readonly outcomeUnknown = true;
}

/** Default text = the SMS in the project requirements (FR-02). */
export const DEFAULT_TWILIO_SMS_TEMPLATE = [
  '🚨 EMERGENCY SOS ALERT!',
  '',
  'I need immediate help. My emergency SOS has been activated.',
  '',
  'Name: {name}',
  'Time: {time}',
  'Current Location: {coords}',
  '',
  'Google Maps Location: {maps}',
  '',
  'Live Location Tracking: {track}',
  '',
  'Please contact me immediately and arrange assistance.',
  '',
  'This is an automated emergency notification from SafeSphere.',
].join('\n');

export const isTwilioSelected = (): boolean => process.env.SMS_PROVIDER?.trim().toLowerCase() === 'twilio';

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  from?: string;
  messagingServiceSid?: string;
  statusCallback?: string;
}

export const readTwilioConfig = (): TwilioConfig => {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const from = process.env.TWILIO_FROM_NUMBER?.trim() || undefined;
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID?.trim() || undefined;
  if (!accountSid || !authToken) {
    throw new Error('Twilio SMS requires TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.');
  }
  if (!from && !messagingServiceSid) {
    throw new Error('Twilio SMS requires TWILIO_FROM_NUMBER (or TWILIO_MESSAGING_SERVICE_SID).');
  }
  if (from && !/^\+\d{7,15}$/.test(from)) {
    throw new Error('TWILIO_FROM_NUMBER must be in E.164 format, e.g. +15551234567.');
  }
  return {
    accountSid, authToken, from, messagingServiceSid,
    statusCallback: process.env.TWILIO_SMS_CALLBACK_URL?.trim() || undefined,
  };
};

export const buildTwilioSmsBody = (vars: {
  name: string;
  time: string;
  lat?: number;
  lng?: number;
  mapsUrl?: string;
  trackUrl?: string;
}): string => {
  const template = process.env.SMS_TEMPLATE?.trim().replace(/\\n/g, '\n') || DEFAULT_TWILIO_SMS_TEMPLATE;
  const coords = typeof vars.lat === 'number' && typeof vars.lng === 'number'
    ? `${vars.lat.toFixed(6)}, ${vars.lng.toFixed(6)}`
    : 'not available';
  return template
    .replace('{name}', vars.name)
    .replace('{time}', vars.time)
    .replace('{coords}', coords)
    .replace('{maps}', vars.mapsUrl || 'not available')
    .replace('{track}', vars.trackUrl || 'not available')
    .slice(0, 1500);
};

/**
 * Twilio request signature: base64(HMAC-SHA1(authToken, fullUrl + sorted(key+value) of POST params)).
 * `url` must be exactly the public callback URL configured with Twilio.
 */
export const computeTwilioSignature = (authToken: string, url: string, params: Record<string, unknown>): string => {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + String(params[k] ?? ''), url);
  return crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
};

export const verifyTwilioSignature = (
  signature: unknown,
  url: string | undefined,
  params: Record<string, unknown>
): boolean => {
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (typeof signature !== 'string' || !url || !token) return false;
  const expected = Buffer.from(computeTwilioSignature(token, url, params));
  const received = Buffer.from(signature);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
};

export interface TwilioSendResult {
  sid: string;
  status: string;
}

export const sendTwilioSms = (to: string, body: string): Promise<TwilioSendResult> => {
  const cfg = readTwilioConfig();
  const form = new URLSearchParams({
    To: to,
    Body: body,
    ...(cfg.messagingServiceSid ? { MessagingServiceSid: cfg.messagingServiceSid } : { From: cfg.from as string }),
    ...(cfg.statusCallback ? { StatusCallback: cfg.statusCallback } : {}),
  }).toString();

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.twilio.com',
        port: 443,
        method: 'POST',
        path: `/2010-04-01/Accounts/${encodeURIComponent(cfg.accountSid)}/Messages.json`,
        auth: `${cfg.accountSid}:${cfg.authToken}`,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(form),
        },
        timeout: 10_000,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => {
          data += c;
          if (data.length > 32_768) req.destroy(new TwilioOutcomeUnknownError('Twilio response too large.'));
        });
        res.on('end', () => {
          const code = res.statusCode || 0;
          let json: { sid?: string; status?: string; message?: string; code?: number } = {};
          try { json = JSON.parse(data); } catch { /* handled below */ }
          if (code < 200 || code >= 300) {
            // Twilio's own message + code explain trial/verification/geo problems; never includes credentials.
            const detail = `${json.message ?? ''}${json.code ? ` (Twilio error ${json.code})` : ''}`.trim().slice(0, 250);
            const msg = `Twilio SMS failed with HTTP ${code || 'unknown'}${detail ? `: ${detail}` : ''}`;
            reject(code >= 500 ? new TwilioOutcomeUnknownError(msg) : new Error(msg));
            return;
          }
          if (!json.sid) {
            reject(new TwilioOutcomeUnknownError('Twilio returned an unreadable SMS response.'));
            return;
          }
          resolve({ sid: json.sid, status: json.status || 'queued' });
        });
      }
    );
    req.on('timeout', () => req.destroy(new TwilioOutcomeUnknownError('Twilio SMS request timed out.')));
    req.on('error', (e) => reject(e instanceof TwilioOutcomeUnknownError ? e : new TwilioOutcomeUnknownError('Unable to reach the Twilio API.')));
    req.end(form);
  });
};
