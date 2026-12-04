/**
 * emergencyDispatchService.ts — everything that happens after SOS is pressed.
 *
 * Design rule from the SRS: SMS, email and voice/conference are INDEPENDENT services started from
 * the same incident. None of them waits for another. SMS (the fastest, most reliable channel)
 * does not even wait for reverse-geocoding or e-mail rendering.
 */
import https from 'node:https';
import mongoose from 'mongoose';
import Incident, { IIncident } from '../models/Incident';
import Journey from '../models/Journey';
import NotificationLog from '../models/NotificationLog';
import TrackingToken from '../models/TrackingToken';
import TrustedContact, { ITrustedContact } from '../models/TrustedContact';
import User from '../models/User';
import VoiceCallCampaign from '../models/VoiceCallCampaign';
import { toE164 } from '../utils/phoneNumber';
import {
  JourneyInfo,
  LocationInfo,
  buildSOSEmailTemplate,
  generateTrackingToken,
  googleMapsUrl,
  notifyTrustedContacts,
} from './notificationService';
import {
  buildSmsBody,
  isSmsEnabled,
  sendSms,
  verifySmsCustomField,
} from './exotelSmsService';
import {
  buildTwilioSmsBody,
  isTwilioSelected,
  readTwilioConfig,
  sendTwilioSms,
  verifyTwilioSignature,
} from './twilioSmsService';
import {
  createVoiceCallCampaign,
  processVoiceCallCampaign,
} from './voiceCallService';

const SMS_MAX_RETRIES = 3;
const smsRetryDelayMs = (attempt: number): number => 60_000 * 2 ** attempt; // 1, 2, 4 minutes

// ─── Links ────────────────────────────────────────────────────────────────────

export const trackingPageUrl = (token: string, incidentId: string): string => {
  const baseUrl = process.env.FRONTEND_URL
    || (process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : undefined);
  if (!baseUrl) throw new Error('FRONTEND_URL must be configured before generating tracking links.');
  const url = new URL(`/track/${encodeURIComponent(incidentId)}`, baseUrl);
  url.searchParams.set('token', token);
  return url.toString();
};

/** Best current position: newest of live fix and the SOS snapshot. */
export const bestIncidentLocation = (incident: IIncident) => {
  const hasFix = (p?: { lat?: number; lng?: number }) =>
    !!p && typeof p.lat === 'number' && typeof p.lng === 'number';
  const live = hasFix(incident.latestLocation) ? incident.latestLocation : undefined;
  const snap = hasFix(incident.locationSnapshot) ? incident.locationSnapshot : undefined;
  if (live?.capturedAt && (!snap?.capturedAt || live.capturedAt >= snap.capturedAt)) return live;
  return snap ?? live;
};

// ─── Reverse geocoding (e-mail only, best effort) ─────────────────────────────

const reverseGeocode = (lat: number, lng: number): Promise<string | undefined> =>
  new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(undefined), 4000);
    https
      .get(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=17&addressdetails=0`,
        { headers: { 'User-Agent': 'SafeSphere-Emergency-App/1.0', Accept: 'application/json' } },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            clearTimeout(timeout);
            try { resolve(JSON.parse(data).display_name ?? undefined); } catch { resolve(undefined); }
          });
        }
      )
      .on('error', () => { clearTimeout(timeout); resolve(undefined); });
  });

// ─── SMS ──────────────────────────────────────────────────────────────────────

/** SMS_PROVIDER=phone → the server sends no SMS; the user's own phone sends it (sms: link on the SOS page). */
export const smsViaPhone = (): boolean => process.env.SMS_PROVIDER?.trim().toLowerCase() === 'phone';

const istTime = (d: Date): string =>
  d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

interface SmsContext {
  incident: IIncident;
  ownerId: string;
  userName: string;
  contact: Pick<ITrustedContact, 'name' | 'phone' | 'email'>;
  retryCount: number;
}

/** Sends one emergency SMS and records the outcome. Returns true when Exotel accepted it. */
export const sendEmergencySms = async (ctx: SmsContext): Promise<boolean> => {
  const to = toE164(ctx.contact.phone);
  const log = await NotificationLog.create({
    owner: ctx.ownerId,
    relatedIncident: ctx.incident._id,
    relatedJourney: ctx.incident.journey,
    channel: 'sms',
    recipientName: ctx.contact.name,
    recipientAddress: to || ctx.contact.phone || 'unknown',
    notificationType: 'sos_alert',
    status: 'pending',
    attemptTime: new Date(),
    retryCount: ctx.retryCount,
  });

  const fail = async (reason: string, retryable: boolean): Promise<false> => {
    log.status = 'failed';
    log.errorMessage = reason.slice(0, 500);
    if (retryable && ctx.retryCount < SMS_MAX_RETRIES) {
      log.nextRetryAt = new Date(Date.now() + smsRetryDelayMs(ctx.retryCount));
    }
    await log.save();
    return false;
  };

  if (!to) return fail('Contact phone number is not a valid international number (use +91XXXXXXXXXX).', false);

  let trackUrl: string | undefined;
  try {
    const raw = await generateTrackingToken({
      incidentId: ctx.incident._id.toString(),
      journeyId: ctx.incident.journey?.toString(),
      ownerId: ctx.ownerId,
      contactName: ctx.contact.name,
      contactEmail: ctx.contact.email,
      contactPhone: to,
      expiryHours: 24,
    });
    trackUrl = trackingPageUrl(raw, ctx.incident._id.toString());
  } catch (e) {
    console.error('[SMS] Could not create tracking link:', e instanceof Error ? e.message : e);
  }

  const loc = bestIncidentLocation(ctx.incident);
  const useTwilio = isTwilioSelected();
  const body = useTwilio
    ? buildTwilioSmsBody({
        name: ctx.userName,
        time: istTime(ctx.incident.createdAt || new Date()),
        lat: loc?.lat,
        lng: loc?.lng,
        mapsUrl: loc ? googleMapsUrl(loc.lat, loc.lng) : undefined,
        trackUrl,
      })
    : buildSmsBody({
        name: ctx.userName,
        time: istTime(ctx.incident.createdAt || new Date()),
        mapsUrl: loc ? googleMapsUrl(loc.lat, loc.lng) : undefined,
        trackUrl,
      });

  if (useTwilio) {
    try {
      readTwilioConfig();
    } catch (e) {
      return fail(e instanceof Error ? e.message : 'Twilio SMS is not configured.', false);
    }
    try {
      const result = await sendTwilioSms(to, body);
      log.status = 'sent';
      log.providerMessageId = result.sid;
      log.deliveryDetail = `twilio:${result.status}`;
      await log.save();
      return true;
    } catch (e) {
      const retryable = !!(e as { outcomeUnknown?: boolean })?.outcomeUnknown;
      return fail(e instanceof Error ? e.message : 'SMS failed.', retryable);
    }
  }

  if (!isSmsEnabled()) {
    if (process.env.NODE_ENV !== 'production') console.info(`[SMS:dev-not-sent] to ${to}: ${body}`);
    return fail('SMS provider is disabled (set SMS_PROVIDER=twilio with the TWILIO_* settings, or EXOTEL_SMS_ENABLED=true).', false);
  }

  try {
    const result = await sendSms(to, body, log._id.toString());
    log.status = 'sent';
    log.providerMessageId = result.sid;
    log.deliveryDetail = result.status;
    await log.save();
    return true;
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'SMS failed.', true);
  }
};

/** Twilio message status callback (signature-verified) → updates the NotificationLog + retry on failure. */
export const handleTwilioStatusCallback = async (
  payload: Record<string, unknown>,
  signature: unknown
): Promise<void> => {
  if (!verifyTwilioSignature(signature, process.env.TWILIO_SMS_CALLBACK_URL?.trim(), payload)) {
    throw new Error('Invalid SMS callback authentication.');
  }
  const sid = String(payload.MessageSid || payload.SmsSid || '');
  const status = String(payload.MessageStatus || payload.SmsStatus || '').toLowerCase();
  if (!/^[A-Za-z0-9]{10,64}$/.test(sid)) throw new Error('SMS callback does not match a notification.');
  const log = await NotificationLog.findOne({ channel: 'sms', providerMessageId: sid });
  if (!log) throw new Error('SMS callback does not match a notification.');
  if (log.status === 'delivered') return;

  const code = payload.ErrorCode ? ` (Twilio error ${String(payload.ErrorCode).slice(0, 10)})` : '';
  if (status === 'delivered') {
    log.status = 'delivered';
    log.deliveryDetail = 'twilio:delivered';
  } else if (status === 'sent' || status === 'queued' || status === 'sending' || status === 'accepted') {
    log.deliveryDetail = `twilio:${status}`;
  } else if (status === 'failed' || status === 'undelivered') {
    log.status = 'failed';
    log.errorMessage = `Twilio reported ${status}${code}`.slice(0, 500);
    log.deliveryDetail = `twilio:${status}`;
    if ((log.retryCount ?? 0) < SMS_MAX_RETRIES) {
      log.nextRetryAt = new Date(Date.now() + smsRetryDelayMs(log.retryCount ?? 0));
    }
  } else {
    log.deliveryDetail = `twilio:${status}`.slice(0, 200);
  }
  await log.save();
};

/** Exotel SMS status callback → updates the NotificationLog (delivered / failed + retry). */
export const handleSmsStatusCallback = async (payload: Record<string, unknown>): Promise<void> => {
  const logId = verifySmsCustomField(payload.CustomField);
  if (!logId) throw new Error('Invalid SMS callback authentication.');
  const status = String(payload.Status || '').toLowerCase();
  const detail = String(payload.DetailedStatus || '').slice(0, 200);
  const log = await NotificationLog.findOne({ _id: logId, channel: 'sms' });
  if (!log) throw new Error('SMS callback does not match a notification.');
  if (log.status === 'delivered') return;

  if (status === 'delivered' || status === 'sent') {
    log.status = status === 'delivered' ? 'delivered' : 'sent';
    log.deliveryDetail = detail || status;
  } else if (status === 'failed' || status === 'failed-dnd') {
    log.status = 'failed';
    log.errorMessage = `Exotel reported ${status}${detail ? `: ${detail}` : ''}`.slice(0, 500);
    log.deliveryDetail = detail || status;
    if (status === 'failed' && (log.retryCount ?? 0) < SMS_MAX_RETRIES) {
      log.nextRetryAt = new Date(Date.now() + smsRetryDelayMs(log.retryCount ?? 0));
    }
  } else {
    log.deliveryDetail = detail || status;
  }
  await log.save();
};

/** Called by the 2-minute scheduler: resend failed SMS while the emergency is still open. */
export const retryFailedSms = async (): Promise<number> => {
  const due = await NotificationLog.find({
    channel: 'sms', status: 'failed', retried: { $ne: true },
    nextRetryAt: { $lte: new Date() },
  }).limit(50);
  let sent = 0;
  for (const log of due) {
    // Claim atomically so two instances never retry the same SMS.
    const claim = await NotificationLog.updateOne({ _id: log._id, retried: { $ne: true } }, { $set: { retried: true } });
    if (!claim.modifiedCount || !log.relatedIncident) continue;
    const incident = await Incident.findOne({ _id: log.relatedIncident, status: { $in: ['open', 'acknowledged'] } });
    if (!incident) continue;
    const [user, contacts] = await Promise.all([
      User.findById(incident.owner).select('name'),
      TrustedContact.find({ owner: incident.owner, isActive: true }),
    ]);
    const contact = contacts.find((c) => toE164(c.phone) === log.recipientAddress);
    if (!user || !contact) continue;
    const ok = await sendEmergencySms({
      incident, ownerId: incident.owner.toString(), userName: user.name, contact,
      retryCount: (log.retryCount ?? 0) + 1,
    });
    if (ok) sent += 1;
  }
  return sent;
};

// ─── E-mail ───────────────────────────────────────────────────────────────────

const sendEmergencyEmail = async (
  incident: IIncident,
  userName: string,
  contact: ITrustedContact,
  journeyInfo: JourneyInfo | undefined
): Promise<boolean> => {
  if (!contact.email) return false;
  const loc = bestIncidentLocation(incident);
  const address = loc ? await reverseGeocode(loc.lat, loc.lng) : undefined;
  const locationInfo: LocationInfo | undefined = loc
    ? {
        lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy, capturedAt: loc.capturedAt, address,
        freshness: Date.now() - new Date(loc.capturedAt).getTime() <= 60_000 ? 'current' : 'last_known',
      }
    : undefined;

  let trackUrl: string | undefined;
  try {
    const raw = await generateTrackingToken({
      incidentId: incident._id.toString(),
      journeyId: incident.journey?.toString(),
      ownerId: incident.owner.toString(),
      contactName: contact.name,
      contactEmail: contact.email,
      contactPhone: toE164(contact.phone),
      expiryHours: 24,
    });
    trackUrl = trackingPageUrl(raw, incident._id.toString());
  } catch (e) {
    console.error('[Tracking] Failed to generate tracking token:', e instanceof Error ? e.message : e);
  }

  const { html, text } = buildSOSEmailTemplate({
    userName,
    incidentId: incident._id.toString(),
    timestamp: new Date(incident.createdAt || Date.now()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    location: locationInfo,
    journey: journeyInfo,
    trackingUrl: trackUrl,
  });
  const { notified } = await notifyTrustedContacts({
    ownerId: incident.owner.toString(),
    contacts: [{ name: contact.name, email: contact.email, phone: contact.phone }],
    subject: `[SafeSphere] SOS ALERT — ${userName} needs help`,
    htmlBody: html,
    textBody: text,
    notificationType: 'sos_alert',
    relatedIncidentId: incident._id.toString(),
    relatedJourneyId: incident.journey?.toString(),
  });
  return notified > 0;
};

// ─── Voice / conference ───────────────────────────────────────────────────────

export const startEmergencyVoice = async (incidentId: string): Promise<void> => {
  const campaign = await createVoiceCallCampaign(incidentId, 'manual_sos');
  if (campaign && ['pending', 'calling'].includes(campaign.status)) {
    await processVoiceCallCampaign(campaign._id.toString());
  }
};

// ─── Orchestrator ─────────────────────────────────────────────────────────────

/**
 * Fire SMS, e-mail and voice/conference concurrently. Safe to call again (e.g. /notify):
 * voice is idempotent per incident; SMS/e-mail are re-sent to contacts.
 */
export const dispatchEmergency = async (
  incidentId: string,
  options: { claim?: boolean } = {}
): Promise<{ contacts: number; notified: number; failed: number }> => {
  if (options.claim) {
    // Exactly-once guard so the recovery sweeper and the request handler never double-send.
    const claimed = await Incident.updateOne(
      { _id: incidentId, 'notificationStatus.attempted': { $ne: true } },
      { $set: { 'notificationStatus.attempted': true, 'notificationStatus.lastAttemptTime': new Date() } }
    );
    if (!claimed.modifiedCount) return { contacts: 0, notified: 0, failed: 0 };
  }
  const incident = await Incident.findById(incidentId);
  if (!incident) throw new Error('Incident not found.');
  const [user, contacts, journey] = await Promise.all([
    User.findById(incident.owner),
    TrustedContact.find({ owner: incident.owner, isActive: true }).sort({ priority: 1 }),
    incident.journey ? Journey.findById(incident.journey) : Promise.resolve(null),
  ]);
  if (!user) throw new Error('Incident owner not found.');

  const journeyInfo: JourneyInfo | undefined = journey
    ? {
        journeyId: journey._id.toString(),
        originLabel: journey.origin.label,
        destinationLabel: journey.destination.label,
        startTime: journey.startTime,
        expectedArrival: journey.expectedArrival,
        status: journey.status,
        latestLocation: journey.latestLocation,
        latestLocationTime: journey.latestLocationTime,
      }
    : undefined;

  // 1) Voice/conference — independent of SMS/e-mail.
  const voice = startEmergencyVoice(incidentId).catch((e) =>
    console.error('[Emergency] Voice/conference start failed:', e instanceof Error ? e.message : e));

  // 2) SMS + e-mail per contact, all contacts in parallel.
  const perContact = contacts.map(async (contact) => {
    const tasks: Array<Promise<boolean>> = [];
    if (contact.phone && contact.smsEnabled !== false && !smsViaPhone()) {
      tasks.push(sendEmergencySms({
        incident, ownerId: incident.owner.toString(), userName: user.name, contact, retryCount: 0,
      }).catch((e) => { console.error('[SMS] Unexpected failure:', e); return false; }));
    }
    if (contact.email) {
      tasks.push(sendEmergencyEmail(incident, user.name, contact, journeyInfo)
        .catch((e) => { console.error('[Email] Unexpected failure:', e); return false; }));
    }
    const results = await Promise.all(tasks);
    return { attempted: tasks.length > 0, ok: results.some(Boolean) };
  });
  const results = await Promise.all(perContact);
  const attempted = results.filter((r) => r.attempted);
  const notified = attempted.filter((r) => r.ok).length;
  const failed = attempted.length - notified;

  await Incident.updateOne(
    { _id: incident._id },
    { $set: { notificationStatus: { attempted: true, contactsNotified: notified, contactsFailed: failed, lastAttemptTime: new Date() } } }
  );
  await voice;
  return { contacts: contacts.length, notified, failed };
};

// ─── Status summary for the dashboard ─────────────────────────────────────────

const maskPhone = (p?: string): string => (p ? `••••${p.slice(-4)}` : '');

export const getEmergencyStatus = async (incidentId: string, ownerId: string) => {
  const incident = await Incident.findOne({ _id: incidentId, owner: ownerId }).select('-locationHistory');
  if (!incident) return null;
  const [logs, campaign, activeTokens, user] = await Promise.all([
    NotificationLog.find({ relatedIncident: incident._id }).sort({ attemptTime: -1 }).limit(100),
    VoiceCallCampaign.findOne({ incident: incident._id }),
    TrackingToken.countDocuments({ incident: incident._id, revoked: false, expiresAt: { $gt: new Date() } }),
    User.findById(ownerId).select('phone'),
  ]);
  const loc = bestIncidentLocation(incident as IIncident);
  const group = (channel: string) =>
    logs.filter((l) => l.channel === channel).map((l) => ({
      id: l._id.toString(), name: l.recipientName,
      to: channel === 'email' ? l.recipientAddress : maskPhone(l.recipientAddress),
      status: l.status, error: l.errorMessage, detail: l.deliveryDetail,
      retryCount: l.retryCount ?? 0, at: l.attemptTime,
    }));

  const conf = campaign?.conference;
  return {
    incident: {
      id: incident._id.toString(), status: incident.status, createdAt: incident.createdAt,
      resolvedAt: incident.resolutionTime, triggerSource: incident.triggerSource,
    },
    location: loc
      ? { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy, capturedAt: loc.capturedAt, googleMapsUrl: googleMapsUrl(loc.lat, loc.lng) }
      : null,
    tracking: {
      active: incident.status === 'open' || incident.status === 'acknowledged',
      activeLinks: activeTokens,
      lastUpdated: incident.latestLocation?.capturedAt ?? incident.locationSnapshot?.capturedAt ?? null,
    },
    smsViaPhone: smsViaPhone(),
    sms: group('sms'),
    email: group('email'),
    voice: group('voice'),
    call: campaign
      ? {
          mode: campaign.mode, status: campaign.status, provider: campaign.provider,
          failureReason: campaign.failureReason,
          conference: conf
            ? {
                roomId: conf.roomId,
                activeParticipants: conf.activeParticipants,
                everConnected: conf.everConnected,
                announcementPlayedAt: conf.announcementPlayedAt,
                replayCount: conf.replayCount,
                participants: [
                  { name: 'You', phone: maskPhone(user?.phone), status: conf.userLeg.status, joinedAt: conf.userLeg.joinedAt, error: conf.userLeg.failureReason },
                  ...campaign.attempts.map((a) => ({
                    name: a.contactName, phone: maskPhone(a.phone), status: a.status,
                    joinedAt: a.joinedAt, retries: a.retryCount ?? 0, error: a.failureReason,
                  })),
                ],
              }
            : {
                participants: campaign.attempts.map((a) => ({
                  name: a.contactName, phone: maskPhone(a.phone), status: a.status, error: a.failureReason,
                })),
              },
        }
      : null,
  };
};

export const recordIncidentLocation = async (
  incidentId: string,
  ownerId: string,
  fix: { lat: number; lng: number; accuracy?: number; capturedAt?: Date; source?: 'web' | 'android' }
): Promise<IIncident | null> => {
  const capturedAt = fix.capturedAt && !Number.isNaN(fix.capturedAt.getTime()) && fix.capturedAt.getTime() <= Date.now() + 60_000
    ? fix.capturedAt : new Date();
  const entry = { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, capturedAt, source: fix.source ?? 'web' };
  return Incident.findOneAndUpdate(
    { _id: new mongoose.Types.ObjectId(incidentId), owner: ownerId, status: { $in: ['open', 'acknowledged'] } },
    {
      $set: { latestLocation: entry },
      $push: { locationHistory: { $each: [entry], $slice: -1000 } },
    },
    { new: true }
  );
};

/** Scheduler safety net: an SOS whose dispatch never started (e.g. server restart) is dispatched. */
export const recoverUndispatchedIncidents = async (): Promise<number> => {
  const cutoff = new Date(Date.now() - 20_000);
  const stuck = await Incident.find({
    status: 'open', source: 'manual', incidentType: 'sos',
    'notificationStatus.attempted': { $ne: true },
    createdAt: { $lte: cutoff },
  }).select('_id').limit(20);
  for (const i of stuck) {
    void dispatchEmergency(i._id.toString(), { claim: true }).catch((e) =>
      console.error('[Emergency] Recovery dispatch failed:', e instanceof Error ? e.message : e));
  }
  return stuck.length;
};


// ─── SMS sent from the user's own phone (no SMS provider, no DLT) ─────────────

/**
 * Builds the emergency text + recipient list for the "Send SMS from my phone" button. A text sent
 * from the user's own SIM is ordinary person-to-person SMS, so no DLT / provider account is needed.
 * A fresh tracking link is created for this message (raw tokens are never stored).
 */
export const buildPhoneSmsDraft = async (incidentId: string, ownerId: string) => {
  const incident = await Incident.findOne({ _id: incidentId, owner: ownerId, status: { $in: ['open', 'acknowledged'] } });
  if (!incident) return null;
  const [user, contacts] = await Promise.all([
    User.findById(ownerId).select('name'),
    TrustedContact.find({ owner: ownerId, isActive: true }).sort({ priority: 1 }),
  ]);
  const recipients = contacts
    .filter((c) => c.phone && c.smsEnabled !== false)
    .map((c) => ({ name: c.name, phone: toE164(c.phone) }))
    .filter((r): r is { name: string; phone: string } => !!r.phone);

  let trackUrl: string | undefined;
  try {
    const raw = await generateTrackingToken({
      incidentId: incident._id.toString(),
      journeyId: incident.journey?.toString(),
      ownerId,
      contactName: 'SMS from user phone',
      expiryHours: 24,
    });
    trackUrl = trackingPageUrl(raw, incident._id.toString());
  } catch (e) {
    console.error('[SMS draft] Could not create tracking link:', e instanceof Error ? e.message : e);
  }
  const loc = bestIncidentLocation(incident as IIncident);
  const message = buildTwilioSmsBody({
    name: user?.name || 'SafeSphere user',
    time: istTime(incident.createdAt || new Date()),
    lat: loc?.lat,
    lng: loc?.lng,
    mapsUrl: loc ? googleMapsUrl(loc.lat, loc.lng) : undefined,
    trackUrl,
  });
  return { message, recipients };
};
