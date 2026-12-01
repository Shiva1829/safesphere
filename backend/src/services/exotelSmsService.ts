/**
 * exotelSmsService.ts — emergency SMS through Exotel's Sms/send API.
 *
 * India requires DLT registration: the message body must match a DLT-approved
 * template exactly, and DltEntityId (plus normally DltTemplateId) must be sent.
 * The body is therefore built from EXOTEL_SMS_TEMPLATE, which must be registered
 * word-for-word on your DLT portal (see docs/EXOTEL_SETUP.md).
 */
import https from 'node:https';
import crypto from 'node:crypto';

export class SmsOutcomeUnknownError extends Error {
  readonly outcomeUnknown = true;
}

export interface SmsConfig {
  accountSid: string;
  apiKey: string;
  apiToken: string;
  sender: string;
  dltEntityId: string;
  dltTemplateId?: string;
  host: string;
  statusCallback?: string;
}

/** Default text. Variables map to DLT {#var#} slots in the same order: name, time, maps, track. */
export const DEFAULT_SMS_TEMPLATE =
  'SOS ALERT! {name} needs immediate help. Time: {time}. Location: {maps} Live tracking: {track} - SafeSphere';

export const isSmsEnabled = (): boolean => process.env.EXOTEL_SMS_ENABLED === 'true';

export const readSmsConfig = (): SmsConfig => {
  const accountSid = process.env.EXOTEL_ACCOUNT_SID?.trim();
  const apiKey = process.env.EXOTEL_API_KEY?.trim();
  const apiToken = process.env.EXOTEL_API_TOKEN?.trim();
  const sender = process.env.EXOTEL_SMS_SENDER?.trim() || process.env.EXOTEL_EXOPHONE?.trim();
  const dltEntityId = process.env.EXOTEL_DLT_ENTITY_ID?.trim();
  if (!accountSid || !apiKey || !apiToken || !sender) {
    throw new Error('Exotel SMS requires EXOTEL_ACCOUNT_SID, EXOTEL_API_KEY, EXOTEL_API_TOKEN and EXOTEL_SMS_SENDER.');
  }
  if (!dltEntityId) {
    throw new Error('EXOTEL_DLT_ENTITY_ID is required for SMS to Indian numbers (DLT compliance).');
  }
  const host = new URL(process.env.EXOTEL_API_HOST?.trim() || 'https://api.in.exotel.com');
  if (host.protocol !== 'https:' || !['api.in.exotel.com', 'api.exotel.com'].includes(host.hostname)) {
    throw new Error('EXOTEL_API_HOST must be api.in.exotel.com or api.exotel.com over HTTPS.');
  }
  const base = process.env.EXOTEL_SMS_CALLBACK_URL?.trim();
  return {
    accountSid, apiKey, apiToken, sender, dltEntityId,
    dltTemplateId: process.env.EXOTEL_DLT_TEMPLATE_ID?.trim() || undefined,
    host: host.hostname,
    statusCallback: base || undefined,
  };
};

/** Fills {name} {time} {maps} {track}. Missing values become a short fallback so the SMS still goes out. */
export const buildSmsBody = (vars: {
  name: string;
  time: string;
  mapsUrl?: string;
  trackUrl?: string;
}): string => {
  const template = process.env.EXOTEL_SMS_TEMPLATE?.trim() || DEFAULT_SMS_TEMPLATE;
  return template
    .replace('{name}', vars.name)
    .replace('{time}', vars.time)
    .replace('{maps}', vars.mapsUrl || 'not available')
    .replace('{track}', vars.trackUrl || 'not available')
    .slice(0, 2000);
};

/** HMAC for the status-callback CustomField so only Exotel-originated callbacks update a log. */
export const signSmsCustomField = (logId: string): string => {
  const secret = process.env.EXOTEL_API_TOKEN || '';
  return `sms:${logId}:${crypto.createHmac('sha256', secret).update(`sms:${logId}`).digest('hex')}`;
};

export const verifySmsCustomField = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const m = /^sms:([a-f\d]{24}):([a-f\d]{64})$/i.exec(value);
  const secret = process.env.EXOTEL_API_TOKEN;
  if (!m || !secret) return null;
  const expected = crypto.createHmac('sha256', secret).update(`sms:${m[1]}`).digest();
  const received = Buffer.from(m[2], 'hex');
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return null;
  return m[1];
};

export interface SendSmsResult {
  sid: string;
  status: string;
}

export const sendSms = (to: string, body: string, logId: string): Promise<SendSmsResult> => {
  const cfg = readSmsConfig();
  const form = new URLSearchParams({
    From: cfg.sender,
    To: to,
    Body: body,
    DltEntityId: cfg.dltEntityId,
    CustomField: signSmsCustomField(logId),
    SmsType: 'transactional',
    Priority: 'high',
    ...(cfg.dltTemplateId ? { DltTemplateId: cfg.dltTemplateId } : {}),
    ...(cfg.statusCallback ? { StatusCallback: cfg.statusCallback } : {}),
  }).toString();

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: cfg.host,
        port: 443,
        method: 'POST',
        path: `/v1/Accounts/${encodeURIComponent(cfg.accountSid)}/Sms/send`,
        auth: `${cfg.apiKey}:${cfg.apiToken}`,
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
          if (data.length > 32_768) req.destroy(new SmsOutcomeUnknownError('Exotel SMS response too large.'));
        });
        res.on('end', () => {
          const code = res.statusCode || 0;
          if (code < 200 || code >= 300) {
            // Surface Exotel's reason (never credentials) to make DLT/sender problems diagnosable.
            let detail = '';
            try {
              const j = JSON.parse(data);
              detail = (j?.RestException?.Message || j?.message || '').toString().slice(0, 200);
            } catch { /* ignore */ }
            const msg = `Exotel SMS request failed with HTTP ${code || 'unknown'}${detail ? `: ${detail}` : ''}`;
            reject(code >= 500 ? new SmsOutcomeUnknownError(msg) : new Error(msg));
            return;
          }
          try {
            const j = JSON.parse(data) as { SMSMessage?: { Sid?: string; Status?: string } };
            const sid = j.SMSMessage?.Sid;
            if (!sid) throw new Error('missing sid');
            resolve({ sid, status: j.SMSMessage?.Status || 'queued' });
          } catch {
            reject(new SmsOutcomeUnknownError('Exotel returned an unreadable SMS response.'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new SmsOutcomeUnknownError('Exotel SMS request timed out.')));
    req.on('error', (e) => reject(e instanceof SmsOutcomeUnknownError ? e : new SmsOutcomeUnknownError('Unable to reach Exotel SMS API.')));
    req.end(form);
  });
};
