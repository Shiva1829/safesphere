/**
 * conferenceCallService.ts — emergency conference calling through Exotel.
 *
 * How the bridge works
 * --------------------
 * Exotel has no "create room" REST call. A conference is built from an Exotel call FLOW
 * (App Bazaar → Flow: Greeting applet → Conference/Huddle applet). Every participant is dialled
 * with `Calls/connect` (From = participant, Url = that flow), so each person who answers hears
 * the emergency announcement and is then placed in the same bridge. Participants are dialled in
 * PARALLEL (not one-after-another) so the user and several contacts can talk together.
 *
 * Legs: the user's own phone ("userLeg") + each trusted contact who is active, has a valid phone
 * and has given voice-call consent ("attempts"). Each leg has its own signed callback id.
 *
 * Retry policy: a leg that was busy / no-answer / failed before it ever joined is redialled up to
 * EXOTEL_CONFERENCE_MAX_RETRIES times (default 2) after EXOTEL_CONFERENCE_RETRY_DELAY_SECONDS.
 * A leg whose outcome is *unknown* (timeout talking to Exotel) is NOT redialled automatically, to
 * avoid double-calling someone in an emergency; it is reported and can be re-triggered by the owner.
 */
import mongoose from 'mongoose';
import Incident from '../models/Incident';
import NotificationLog from '../models/NotificationLog';
import VoiceCallCampaign, {
  IVoiceCallCampaign,
  VoiceCallAttemptStatus,
} from '../models/VoiceCallCampaign';
import TwilioVoiceProvider from './voiceCallProviders/TwilioVoiceProvider';
import ExotelConnectProvider, {
  ExotelCallOutcomeUnknownError,
} from './voiceCallProviders/ExotelConnectProvider';
import {
  ExotelCallbackPayload,
  VoiceCallProvider,
  createExotelCallbackCustomField,
  errorMessage,
  liveProviderName,
  isE164,
  mapProviderStatus,
  updateNotificationLog,
} from './voiceCallService';

export type LegRef = { kind: 'user' } | { kind: 'contact'; id: string };

const maxRetries = (): number => {
  const n = parseInt(process.env.EXOTEL_CONFERENCE_MAX_RETRIES ?? '2', 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 5) : 2;
};
const retryDelayMs = (): number => {
  const n = parseInt(process.env.EXOTEL_CONFERENCE_RETRY_DELAY_SECONDS ?? '45', 10);
  return (Number.isFinite(n) && n >= 5 ? n : 45) * 1000;
};
const timeLimitSeconds = (): number => {
  const n = parseInt(process.env.EXOTEL_CONFERENCE_MAX_MINUTES ?? '60', 10);
  return (Number.isFinite(n) && n >= 1 ? Math.min(n, 240) : 60) * 60;
};

const liveStatuses: VoiceCallAttemptStatus[] = ['initiating', 'initiated', 'ringing', 'in-progress'];
const rank: Record<string, number> = {
  queued: 0, initiating: 1, initiated: 2, ringing: 3, 'in-progress': 4,
  connected: 5, 'no-answer': 5, busy: 5, failed: 5, skipped: 5, cancelled: 5,
};

// ─── Pure decision logic (unit-tested) ────────────────────────────────────────

export interface LegSnapshot {
  status: VoiceCallAttemptStatus;
  joinedAt?: Date;
  retryCount?: number;
}

export interface LegTransition {
  status: VoiceCallAttemptStatus;
  /** true → leg goes back to `queued` for an automatic redial. */
  retry: boolean;
  joined: boolean;
  ended: boolean;
  reason?: string;
}

/**
 * Decide the next state of one conference leg from a provider status.
 * Returns null when the event should be ignored (stale / out-of-order / already final).
 */
export const decideLegTransition = (
  leg: LegSnapshot,
  mapped: NonNullable<ReturnType<typeof mapProviderStatus>>,
  rawStatus: string,
  opts: { incidentOpen: boolean; maxRetries: number }
): LegTransition | null => {
  if (rank[leg.status] >= 5) return null; // already final
  const joined = Boolean(leg.joinedAt) || leg.status === 'in-progress';

  if (mapped === 'initiated' || mapped === 'ringing') {
    if (rank[mapped] <= rank[leg.status]) return null;
    return { status: mapped, retry: false, joined: false, ended: false };
  }
  if (mapped === 'in-progress') {
    return { status: 'in-progress', retry: false, joined: !leg.joinedAt, ended: false };
  }
  if (mapped === 'connected') {
    // Call completed after real conversation time → this participant did join and talk.
    return { status: 'connected', retry: false, joined: !leg.joinedAt, ended: true };
  }
  // busy / no-answer / failed
  if (joined) {
    // They were in the bridge and dropped; not a delivery failure, do not redial blindly.
    return { status: 'connected', retry: false, joined: false, ended: true, reason: `Left the conference (${rawStatus}).` };
  }
  const canRetry = opts.incidentOpen && (leg.retryCount ?? 0) < opts.maxRetries;
  return {
    status: canRetry ? 'queued' : mapped,
    retry: canRetry,
    joined: false,
    ended: !canRetry,
    reason: `Call was ${mapped === 'failed' ? `not completed (${rawStatus})` : mapped}.`,
  };
};

// ─── Leg persistence helpers ──────────────────────────────────────────────────

const legFilter = (campaignId: string, ref: LegRef, from: VoiceCallAttemptStatus[]) =>
  ref.kind === 'user'
    ? { _id: campaignId, 'conference.userLeg.status': { $in: from } }
    : { _id: campaignId, attempts: { $elemMatch: { _id: ref.id, status: { $in: from } } } };

const legSet = (ref: LegRef, fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [
      ref.kind === 'user' ? `conference.userLeg.${k}` : `attempts.$.${k}`,
      v,
    ])
  );

const updateLeg = async (
  campaignId: string,
  ref: LegRef,
  from: VoiceCallAttemptStatus[],
  fields: Record<string, unknown>
): Promise<boolean> => {
  const res = await VoiceCallCampaign.updateOne(legFilter(campaignId, ref, from), { $set: legSet(ref, fields) });
  return res.modifiedCount > 0;
};

interface FlatLeg {
  ref: LegRef;
  phone: string;
  status: VoiceCallAttemptStatus;
  providerCallId?: string;
  joinedAt?: Date;
  retryCount?: number;
  nextRetryAt?: Date;
  startedAt?: Date;
  notificationLog?: mongoose.Types.ObjectId;
}

export const flattenLegs = (campaign: IVoiceCallCampaign): FlatLeg[] => {
  const legs: FlatLeg[] = [];
  const u = campaign.conference?.userLeg;
  if (u) {
    legs.push({
      ref: { kind: 'user' }, phone: u.phone, status: u.status, providerCallId: u.providerCallId,
      joinedAt: u.joinedAt, retryCount: u.retryCount, nextRetryAt: u.nextRetryAt, startedAt: u.startedAt,
    });
  }
  for (const a of campaign.attempts) {
    legs.push({
      ref: { kind: 'contact', id: a._id.toString() }, phone: a.phone, status: a.status,
      providerCallId: a.providerCallId, joinedAt: a.joinedAt, retryCount: a.retryCount,
      nextRetryAt: a.nextRetryAt, startedAt: a.startedAt, notificationLog: a.notificationLog,
    });
  }
  return legs;
};

const legId = (campaign: IVoiceCallCampaign, ref: LegRef): string =>
  ref.kind === 'user' ? campaign.conference!.userLeg._id.toString() : ref.id;

/** Recompute participants-in-bridge and, when every leg is final, close the campaign. */
const refreshConferenceState = async (campaignId: string): Promise<void> => {
  const campaign = await VoiceCallCampaign.findById(campaignId);
  if (!campaign || campaign.mode !== 'conference' || !campaign.conference) return;
  const legs = flattenLegs(campaign);
  const active = legs.filter((l) => l.status === 'in-progress').length;
  const anyJoined = legs.some((l) => Boolean(l.joinedAt));
  const pending = legs.some((l) => l.status === 'queued' || liveStatuses.includes(l.status));

  const $set: Record<string, unknown> = { 'conference.activeParticipants': active };
  if (anyJoined) $set['conference.everConnected'] = true;
  if (active >= 1 && !campaign.conference.announcementPlayedAt) {
    // The Exotel flow plays the announcement as each person joins; record the first time it played.
    $set['conference.announcementPlayedAt'] = new Date();
  }
  await VoiceCallCampaign.updateOne({ _id: campaignId, status: { $in: ['pending', 'calling'] } }, { $set });

  if (!pending) {
    const everConnected = anyJoined || campaign.conference.everConnected;
    await VoiceCallCampaign.updateOne(
      { _id: campaignId, status: { $in: ['pending', 'calling'] } },
      {
        $set: {
          status: everConnected ? 'connected' : 'exhausted',
          completedAt: new Date(),
          ...(everConnected ? {} : { failureReason: 'No conference participant could be reached.' }),
        },
      }
    );
  }
};

// ─── Dialling ─────────────────────────────────────────────────────────────────

const dialLeg = async (
  campaign: IVoiceCallCampaign,
  leg: FlatLeg,
  provider: VoiceCallProvider
): Promise<void> => {
  const campaignId = campaign._id.toString();
  const id = legId(campaign, leg.ref);
  const claimed = await updateLeg(campaignId, leg.ref, ['queued'], {
    status: 'initiating',
    startedAt: new Date(),
    nextRetryAt: undefined,
    failureReason: undefined,
  });
  if (!claimed) return;
  await VoiceCallCampaign.updateOne(
    { _id: campaignId, status: 'pending' },
    { $set: { status: 'calling', startedAt: campaign.startedAt || new Date() } }
  );

  let logId: mongoose.Types.ObjectId | undefined;
  if (leg.ref.kind === 'contact') {
    const a = campaign.attempts.find((x) => x._id.toString() === id);
    try {
      const log = await NotificationLog.create({
        owner: campaign.owner, relatedIncident: campaign.incident, channel: 'voice',
        recipientName: a?.contactName || 'Contact', recipientAddress: leg.phone,
        notificationType: 'sos_alert', status: 'pending', attemptTime: new Date(),
        retryCount: leg.retryCount ?? 0,
      });
      logId = log._id;
      await updateLeg(campaignId, leg.ref, ['initiating'], { notificationLog: log._id });
    } catch { /* logging must never block the call */ }
  }

  if (provider.name !== 'mock' && !isE164(leg.phone)) {
    await updateLeg(campaignId, leg.ref, ['initiating'], {
      status: 'skipped', endedAt: new Date(),
      failureReason: 'Phone number must be in E.164 format (+91…) for live calling.',
    });
    return;
  }

  try {
    const result = await provider.startCall({
      campaignId,
      attemptId: id,
      from: leg.phone,
      to: '',
      callbackUrl: (provider.name === 'twilio' ? process.env.TWILIO_CALLBACK_URL : process.env.EXOTEL_CALLBACK_URL) || '',
      customField: provider.name !== 'mock' ? createExotelCallbackCustomField(campaignId, id) : '',
      flowUrl: process.env.EXOTEL_CONFERENCE_FLOW_URL?.trim(),
      conferenceRoom: campaign.conference?.roomId,
      timeLimitSeconds: timeLimitSeconds(),
    });
    const status: VoiceCallAttemptStatus =
      result.status === 'ringing' ? 'ringing'
      : result.status === 'in-progress' || result.status === 'connected' ? 'in-progress'
      : 'initiated';
    // Only move forward from `initiating`: a fast callback may already have advanced the leg.
    await updateLeg(campaignId, leg.ref, ['initiating'], { status, providerCallId: result.providerCallId });
    // If a fast callback already advanced the leg, the provider id may still be missing: store it.
    await VoiceCallCampaign.updateOne(
      leg.ref.kind === 'user'
        ? { _id: campaignId, 'conference.userLeg.providerCallId': null }
        : { _id: campaignId, attempts: { $elemMatch: { _id: id, providerCallId: null } } },
      { $set: legSet(leg.ref, { providerCallId: result.providerCallId }) }
    );
    if (logId) {
      await NotificationLog.updateOne({ _id: logId }, { $set: { status: status === 'in-progress' ? 'ringing' : status, providerMessageId: result.providerCallId } });
    }
  } catch (error) {
    const reason = errorMessage(error);
    const unknown = error instanceof ExotelCallOutcomeUnknownError
      || (error as { outcomeUnknown?: boolean })?.outcomeUnknown === true;
    const current = (await VoiceCallCampaign.findById(campaignId)) as IVoiceCallCampaign | null;
    const cur = current ? flattenLegs(current).find((l) => legId(current, l.ref) === id) : undefined;
    const t = decideLegTransition(
      { status: 'initiating', retryCount: cur?.retryCount },
      'failed', 'request-failed',
      { incidentOpen: true, maxRetries: unknown ? 0 : maxRetries() }
    );
    await applyTransition(campaignId, leg.ref, ['initiating'], t, reason, cur?.retryCount ?? 0);
    if (logId) await updateNotificationLog({ notificationLog: logId } as never, 'failed', undefined, reason);
    await refreshConferenceState(campaignId);
  }
};

const applyTransition = async (
  campaignId: string,
  ref: LegRef,
  from: VoiceCallAttemptStatus[],
  t: LegTransition | null,
  reason: string | undefined,
  currentRetry: number,
  rawStatus?: string
): Promise<boolean> => {
  if (!t) return false;
  const now = new Date();
  return updateLeg(campaignId, ref, from, {
    status: t.status,
    ...(rawStatus ? { callbackStatus: rawStatus } : {}),
    ...(t.joined ? { joinedAt: now } : {}),
    ...(t.ended ? { endedAt: now } : {}),
    ...(t.retry
      ? { retryCount: currentRetry + 1, nextRetryAt: new Date(now.getTime() + retryDelayMs()), providerCallId: undefined, endedAt: undefined }
      : {}),
    ...(t.reason || reason ? { failureReason: (reason || t.reason || '').slice(0, 500) } : {}),
  });
};

/** Dial every queued leg (whose retry time has come) in parallel. */
export const processConferenceCampaign = async (
  campaignId: string,
  providerOverride?: VoiceCallProvider
): Promise<void> => {
  const campaign = await VoiceCallCampaign.findById(campaignId);
  if (!campaign || campaign.mode !== 'conference' || !campaign.conference) return;
  if (!['pending', 'calling'].includes(campaign.status)) return;

  const incident = await Incident.findOne({ _id: campaign.incident, status: 'open' }).select('_id');
  if (!incident) {
    await closeConferenceForIncident(campaign, 'Incident is no longer open.');
    return;
  }

  const provider = providerOverride || new ExotelConnectProvider();
  const now = Date.now();
  const due = flattenLegs(campaign).filter(
    (l) => l.status === 'queued' && (!l.nextRetryAt || l.nextRetryAt.getTime() <= now)
  );
  await Promise.allSettled(due.map((leg) => dialLeg(campaign, leg, provider)));
  await refreshConferenceState(campaignId);
};

const closeConferenceForIncident = async (campaign: IVoiceCallCampaign, reason: string): Promise<void> => {
  const id = campaign._id.toString();
  const now = new Date();
  await VoiceCallCampaign.updateOne(
    { _id: id, status: { $in: ['pending', 'calling'] } },
    {
      $set: {
        status: campaign.conference?.everConnected ? 'connected' : 'cancelled',
        completedAt: now,
        failureReason: reason,
        'attempts.$[q].status': 'cancelled',
        'attempts.$[q].endedAt': now,
      },
    },
    { arrayFilters: [{ 'q.status': 'queued' }] }
  );
  await VoiceCallCampaign.updateOne(
    { _id: id, 'conference.userLeg.status': 'queued' },
    { $set: { 'conference.userLeg.status': 'cancelled', 'conference.userLeg.endedAt': now } }
  );
};

// ─── Provider callbacks ───────────────────────────────────────────────────────

export const handleConferenceCallback = async (
  campaign: IVoiceCallCampaign,
  legIdValue: string,
  payload: ExotelCallbackPayload,
  rawStatus: string
): Promise<void> => {
  const campaignId = campaign._id.toString();
  const legs = flattenLegs(campaign);
  const leg = legs.find((l) => legId(campaign, l.ref) === legIdValue);
  if (!leg) throw new Error('Exotel callback does not match an active call attempt.');

  const callSid = payload.CallSid!.trim();
  // Ignore events for a previous dial of the same leg (after a redial).
  if (leg.providerCallId && leg.providerCallId !== callSid) return;

  const mapped = mapProviderStatus(rawStatus, payload.ConversationDuration);
  if (!mapped) throw new Error('Malformed Exotel callback status.');

  const incident = await Incident.findOne({ _id: campaign.incident, status: 'open' }).select('_id');
  const transition = decideLegTransition(
    { status: leg.status, joinedAt: leg.joinedAt, retryCount: leg.retryCount },
    mapped, rawStatus,
    { incidentOpen: Boolean(incident), maxRetries: maxRetries() }
  );
  if (!transition) return;

  // A callback can beat the HTTP response that stores the provider id: adopt it now.
  if (!leg.providerCallId) {
    await updateLeg(campaignId, leg.ref, [leg.status], { providerCallId: callSid });
  }
  const applied = await applyTransition(
    campaignId, leg.ref, [leg.status, 'initiating', 'initiated', 'ringing', 'in-progress'],
    transition, undefined, leg.retryCount ?? 0, rawStatus
  );
  if (applied && leg.notificationLog) {
    const logStatus = transition.status === 'connected' ? 'connected'
      : transition.status === 'queued' || transition.status === 'failed' || transition.status === 'busy' || transition.status === 'no-answer' ? 'failed'
      : transition.status === 'in-progress' ? 'connected' : transition.status;
    await NotificationLog.updateOne(
      { _id: leg.notificationLog },
      { $set: { status: logStatus, providerMessageId: callSid, ...(transition.reason ? { errorMessage: transition.reason } : {}) } }
    );
  }
  await refreshConferenceState(campaignId);
  if (applied && transition.retry) {
    setTimeout(() => {
      void processConferenceCampaign(campaignId).catch((e) => console.error('[Conference] Redial failed:', errorMessage(e)));
    }, retryDelayMs() + 500).unref?.();
  }
};

// ─── Owner actions ────────────────────────────────────────────────────────────

/**
 * "Replay alert" / "add responders": redial every participant who is not currently in the bridge
 * so they hear the emergency announcement again as they join. People already on the call are not
 * interrupted — Exotel's public API cannot inject audio into a live call.
 */
export const requeueMissingParticipants = async (
  incidentId: string
): Promise<{ requeued: number; alreadyConnected: number }> => {
  const campaign = await VoiceCallCampaign.findOne({ incident: incidentId });
  if (!campaign || campaign.mode !== 'conference' || !campaign.conference) return { requeued: 0, alreadyConnected: 0 };
  const incident = await Incident.findOne({ _id: incidentId, status: 'open' }).select('_id');
  if (!incident) return { requeued: 0, alreadyConnected: 0 };

  let requeued = 0;
  let alreadyConnected = 0;
  for (const leg of flattenLegs(campaign)) {
    if (leg.status === 'in-progress') { alreadyConnected += 1; continue; }
    if (liveStatuses.includes(leg.status) || leg.status === 'queued') continue;
    const ok = await updateLeg(campaign._id.toString(), leg.ref,
      ['connected', 'no-answer', 'busy', 'failed', 'skipped', 'cancelled'],
      { status: 'queued', nextRetryAt: undefined, retryCount: 0, endedAt: undefined, providerCallId: undefined, joinedAt: undefined, failureReason: undefined });
    if (ok) requeued += 1;
  }
  await VoiceCallCampaign.updateOne(
    { _id: campaign._id },
    {
      $set: { status: 'calling', completedAt: undefined, 'conference.lastReplayAt': new Date() },
      $inc: { 'conference.replayCount': 1 },
    }
  );
  return { requeued, alreadyConnected };
};

// ─── Reconciliation (called by the 2-minute scheduler) ────────────────────────

export const reconcileConferenceCampaigns = async (): Promise<void> => {
  const campaigns = await VoiceCallCampaign.find({
    mode: 'conference',
    status: { $in: ['pending', 'calling'] },
  }).limit(50);
  const liveName = liveProviderName();
  const live = liveName !== null;
  const exotel = liveName === 'twilio' ? new TwilioVoiceProvider() : new ExotelConnectProvider();

  for (const campaign of campaigns) {
    const id = campaign._id.toString();
    // Stuck "initiating" with no provider id: outcome unknown → fail the leg, never redial.
    for (const leg of flattenLegs(campaign)) {
      if (leg.status === 'initiating' && !leg.providerCallId && leg.startedAt
        && Date.now() - leg.startedAt.getTime() > 2 * 60_000) {
        await updateLeg(id, leg.ref, ['initiating'], {
          status: 'failed', endedAt: new Date(),
          failureReason: 'Provider outcome unknown after restart; not redialled to avoid a duplicate call.',
        });
      }
      // Poll Exotel for legs whose terminal callback may have been missed.
      if (live && leg.providerCallId && liveStatuses.includes(leg.status) && exotel.getCallStatus) {
        try {
          const s = await exotel.getCallStatus(leg.providerCallId);
          await handleConferenceCallback(
            campaign, legId(campaign, leg.ref),
            { CallSid: s.providerCallId, Status: s.status, ConversationDuration: s.conversationDuration },
            s.status
          );
        } catch (e) {
          console.error(`[Conference] Could not reconcile call ${leg.providerCallId}:`, errorMessage(e));
        }
      }
    }
    await processConferenceCampaign(id);
    await refreshConferenceState(id);
  }
};
