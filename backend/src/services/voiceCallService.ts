import crypto from 'crypto';
import mongoose from 'mongoose';
import Incident from '../models/Incident';
import MockVoiceCallTestCampaign from '../models/MockVoiceCallTestCampaign';
import NotificationLog from '../models/NotificationLog';
import TrustedContact, { ITrustedContact } from '../models/TrustedContact';
import User from '../models/User';
import VoiceCallCampaign, {
  IVoiceCallAttempt,
  IVoiceCallCampaign,
  VoiceCallAttemptStatus,
} from '../models/VoiceCallCampaign';
import { isValidPhoneNumber, normalizePhoneNumber } from '../utils/phoneNumber';
import ExotelConnectProvider, {
  ExotelCallOutcomeUnknownError,
} from './voiceCallProviders/ExotelConnectProvider';
import MockVoiceCallProvider from './voiceCallProviders/MockVoiceCallProvider';
import TwilioVoiceProvider from './voiceCallProviders/TwilioVoiceProvider';
import { ApiError } from '../middleware/errorHandler';
import {
  handleConferenceCallback,
  processConferenceCampaign,
  reconcileConferenceCampaigns,
} from './conferenceCallService';

export type ProviderCallStatus =
  | 'initiated'
  | 'ringing'
  | 'in-progress'
  | 'connected'
  | 'no-answer'
  | 'busy'
  | 'failed';

export interface StartCallInput {
  campaignId: string;
  attemptId: string;
  from: string;
  to: string;
  callbackUrl: string;
  customField: string;
  /** Conference mode: Exotel call-flow URL to run after `from` answers (no `to`). */
  flowUrl?: string;
  /** Twilio conference mode: the room all legs join. */
  conferenceRoom?: string;
  timeLimitSeconds?: number;
}

export interface StartCallResult {
  providerCallId: string;
  status: ProviderCallStatus;
  failureReason?: string;
}

export interface ProviderCallStatusResult {
  providerCallId: string;
  status: string;
  conversationDuration?: number;
}

export interface VoiceCallProvider {
  readonly name: 'mock' | 'exotel' | 'twilio';
  startCall(input: StartCallInput): Promise<StartCallResult>;
  getCallStatus?(providerCallId: string): Promise<ProviderCallStatusResult>;
}

export interface ExotelCallbackPayload {
  CallSid?: string;
  Status?: string;
  CallStatus?: string;
  CustomField?: string;
  ConversationDuration?: string | number;
  EventType?: string;
  DateUpdated?: string;
  EventId?: string;
  event_id?: string;
  Legs?: unknown;
}

export interface MockVoiceCallTestResult {
  campaignId: string;
  status: VoiceCallAttemptStatus;
  attempt: {
    contactName: string;
    priority: number;
    status: VoiceCallAttemptStatus;
    providerCallId: string;
    failureReason?: string;
    startedAt: Date;
    completedAt: Date;
  };
  duplicate: boolean;
}

export const activeAttemptStatuses: VoiceCallAttemptStatus[] = [
  'initiating',
  'initiated',
  'ringing',
  'in-progress',
];
export const terminalCampaignStatuses = ['connected', 'exhausted', 'cancelled', 'failed'];
const terminalAttemptStatuses: VoiceCallAttemptStatus[] = [
  'connected',
  'no-answer',
  'busy',
  'failed',
  'skipped',
  'cancelled',
];

export const getConfiguredProviderName = (): 'mock' | 'exotel' | 'twilio' => {
  const configured = process.env.VOICE_CALL_PROVIDER?.trim().toLowerCase() || 'mock';
  if (configured !== 'mock' && configured !== 'exotel' && configured !== 'twilio') {
    throw new Error('VOICE_CALL_PROVIDER must be mock, exotel or twilio.');
  }
  if (configured !== 'mock' && process.env.NODE_ENV !== 'production') {
    console.warn(`[VoiceCall] ${configured} live calls are production-only; using mock provider.`);
    return 'mock';
  }
  if (configured === 'exotel' && process.env.EXOTEL_LIVE_CALLS_ENABLED !== 'true') {
    console.warn('[VoiceCall] Exotel mode requested but live calls are disabled; using mock provider.');
    return 'mock';
  }
  if (configured === 'twilio' && process.env.TWILIO_LIVE_CALLS_ENABLED !== 'true') {
    console.warn('[VoiceCall] Twilio mode requested but TWILIO_LIVE_CALLS_ENABLED is not true; using mock provider.');
    return 'mock';
  }
  return configured;
};

/** True when real calls will be placed by the configured provider (used by the status pollers). */
export const liveProviderName = (): 'exotel' | 'twilio' | null => {
  if (process.env.NODE_ENV !== 'production') return null;
  const name = process.env.VOICE_CALL_PROVIDER?.trim().toLowerCase();
  if (name === 'exotel' && process.env.EXOTEL_LIVE_CALLS_ENABLED === 'true') return 'exotel';
  if (name === 'twilio' && process.env.TWILIO_LIVE_CALLS_ENABLED === 'true') return 'twilio';
  return null;
};

/**
 * conference  → every participant (the user + consenting contacts) is dialled in parallel into an
 *               Exotel conference flow (needs EXOTEL_CONFERENCE_FLOW_URL and the live Exotel provider).
 * sequential  → original behaviour: user is bridged to one contact at a time, in priority order.
 */
export const resolveCallMode = (providerName: 'mock' | 'exotel' | 'twilio'): 'conference' | 'sequential' => {
  // Twilio builds its own conference room (TwiML), so it is always conference mode.
  if (providerName === 'twilio') return 'conference';
  if ((process.env.VOICE_CALL_MODE?.trim().toLowerCase() || 'conference') !== 'conference') return 'sequential';
  if (providerName !== 'exotel') return 'sequential';
  return process.env.EXOTEL_CONFERENCE_FLOW_URL?.trim() ? 'conference' : 'sequential';
};

export const createProvider = (name: 'mock' | 'exotel' | 'twilio'): VoiceCallProvider =>
  name === 'exotel' ? new ExotelConnectProvider()
  : name === 'twilio' ? new TwilioVoiceProvider()
  : new MockVoiceCallProvider();

export const errorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : 'Call initiation failed.').slice(0, 500);

export const runMockVoiceCallTest = async (
  ownerId: string,
  contactId: string
): Promise<MockVoiceCallTestResult> => {
  if (process.env.NODE_ENV === 'production'
    || process.env.VOICE_CALL_PROVIDER !== 'mock'
    || process.env.EXOTEL_LIVE_CALLS_ENABLED !== 'false') {
    throw new ApiError('Mock voice-call tests are available only in explicitly configured non-production mock mode.', 403);
  }

  const contact = await TrustedContact.findOne({
    _id: contactId,
    owner: ownerId,
    isActive: true,
    voiceCallConsent: true,
  }).select('name phone priority');
  if (!contact) {
    throw new ApiError('An active trusted contact with confirmed voice-call consent is required.', 404);
  }
  if (!contact.phone?.trim() || !isValidPhoneNumber(contact.phone)) {
    throw new ApiError('The trusted contact must have a valid phone number.', 400);
  }

  const testKey = `${ownerId}:${contactId}`;
  const existing = await MockVoiceCallTestCampaign.findOne({ testKey });
  if (existing) {
    return {
      campaignId: existing._id.toString(),
      status: existing.status,
      attempt: {
        contactName: existing.contactName,
        priority: existing.priority,
        status: existing.status,
        providerCallId: existing.providerCallId,
        failureReason: existing.failureReason,
        startedAt: existing.startedAt,
        completedAt: existing.completedAt,
      },
      duplicate: true,
    };
  }

  const startedAt = new Date();
  const campaignId = crypto.randomUUID();
  const mockResult = await new MockVoiceCallProvider().startCall({
    campaignId,
    attemptId: crypto.randomUUID(),
    from: 'mock-user',
    to: normalizePhoneNumber(contact.phone) || contact.phone,
    callbackUrl: '',
    customField: '',
  });
  const completedAt = new Date();
  try {
    const campaign = await MockVoiceCallTestCampaign.create({
      testKey,
      owner: ownerId,
      contact: contact._id,
      contactName: contact.name,
      phone: normalizePhoneNumber(contact.phone) || contact.phone,
      priority: contact.priority,
      providerCallId: mockResult.providerCallId,
      status: mockResult.status,
      failureReason: mockResult.failureReason,
      startedAt,
      completedAt,
    });
    return {
      campaignId: campaign._id.toString(),
      status: campaign.status,
      attempt: {
        contactName: campaign.contactName,
        priority: campaign.priority,
        status: campaign.status,
        providerCallId: campaign.providerCallId,
        failureReason: campaign.failureReason,
        startedAt: campaign.startedAt,
        completedAt: campaign.completedAt,
      },
      duplicate: false,
    };
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 11000) {
      throw error;
    }
    const campaign = await MockVoiceCallTestCampaign.findOne({ testKey });
    if (!campaign) throw error;
    return {
      campaignId: campaign._id.toString(),
      status: campaign.status,
      attempt: {
        contactName: campaign.contactName,
        priority: campaign.priority,
        status: campaign.status,
        providerCallId: campaign.providerCallId,
        failureReason: campaign.failureReason,
        startedAt: campaign.startedAt,
        completedAt: campaign.completedAt,
      },
      duplicate: true,
    };
  }
};

export const selectEligibleContacts = (
  contacts: ITrustedContact[]
): ITrustedContact[] =>
  contacts
    .filter((contact) =>
      contact.isActive === true
      && contact.voiceCallConsent === true
      && Boolean(contact.phone?.trim())
      && isValidPhoneNumber(contact.phone || '')
    )
    .sort((a, b) => a.priority - b.priority
      || a.createdAt.getTime() - b.createdAt.getTime());

const callbackSignature = (campaignId: string, attemptId: string, secret: string): string =>
  crypto.createHmac('sha256', secret).update(`${campaignId}:${attemptId}`).digest('hex');

const callbackSecret = (): string | undefined => process.env.EXOTEL_API_TOKEN || process.env.TWILIO_AUTH_TOKEN;

export const createExotelCallbackCustomField = (campaignId: string, attemptId: string): string => {
  const secret = callbackSecret();
  if (!secret) throw new Error('Exotel callback authentication is not configured.');
  return `v1:${campaignId}:${attemptId}:${callbackSignature(campaignId, attemptId, secret)}`;
};

const verifyCallbackCustomField = (value: string | undefined): { campaignId: string; attemptId: string } | null => {
  const secret = callbackSecret();
  if (!secret || !value) return null;
  const match = /^v1:([a-f\d]{24}):([a-f\d]{24}):([a-f\d]{64})$/i.exec(value);
  if (!match) return null;
  const [, campaignId, attemptId, receivedSignature] = match;
  const expectedSignature = callbackSignature(campaignId, attemptId, secret);
  const received = Buffer.from(receivedSignature, 'hex');
  const expected = Buffer.from(expectedSignature, 'hex');
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;
  return { campaignId, attemptId };
};

const isCampaignTerminal = (campaign: IVoiceCallCampaign): boolean =>
  terminalCampaignStatuses.includes(campaign.status);

interface CallbackUpdateOptions {
  fingerprint?: string;
  providerCallId?: string;
}

const updateAttempt = async (
  campaignId: string,
  attemptId: string,
  currentStatuses: VoiceCallAttemptStatus[],
  updates: Record<string, unknown>,
  campaignUpdates: Record<string, unknown> = {},
  callbackOptions: CallbackUpdateOptions = {}
) => {
  const attemptFilter: Record<string, unknown> = {
    _id: attemptId,
    status: { $in: currentStatuses },
    ...(callbackOptions.fingerprint
      ? { callbackEventFingerprints: { $ne: callbackOptions.fingerprint } }
      : {}),
    ...(callbackOptions.providerCallId
      ? {
          $or: [
            { providerCallId: callbackOptions.providerCallId },
            { providerCallId: { $exists: false } },
          ],
        }
      : {}),
  };
  const update: Record<string, unknown> = {
    $set: {
      ...Object.fromEntries(Object.entries(updates).map(([key, value]) => [`attempts.$.${key}`, value])),
      ...campaignUpdates,
    },
  };
  if (callbackOptions.fingerprint) {
    update.$addToSet = { 'attempts.$.callbackEventFingerprints': callbackOptions.fingerprint };
    update.$pull = { 'attempts.$.pendingCallbackEvents': { fingerprint: callbackOptions.fingerprint } };
  }
  return VoiceCallCampaign.updateOne(
    {
      _id: campaignId,
      status: { $nin: terminalCampaignStatuses },
      attempts: { $elemMatch: attemptFilter },
    },
    update
  );
};

export const updateNotificationLog = async (
  attempt: IVoiceCallAttempt,
  status: 'initiated' | 'ringing' | 'connected' | 'failed' | 'cancelled',
  providerCallId?: string,
  failureReason?: string
): Promise<void> => {
  if (!attempt.notificationLog) return;
  await NotificationLog.updateOne(
    { _id: attempt.notificationLog },
    {
      $set: {
        status,
        ...(providerCallId ? { providerMessageId: providerCallId } : {}),
        ...(failureReason ? { errorMessage: failureReason.slice(0, 500) } : {}),
      },
    }
  );
};

const cancelQueuedAttempts = async (campaignId: string): Promise<void> => {
  await VoiceCallCampaign.updateOne(
    { _id: campaignId, attempts: { $elemMatch: { status: 'queued' } } },
    {
      $set: {
        'attempts.$[queued].status': 'cancelled',
        'attempts.$[queued].endedAt': new Date(),
      },
    },
    { arrayFilters: [{ 'queued.status': 'queued' }] }
  );
};

const cancelCampaignDocument = async (
  campaign: IVoiceCallCampaign,
  reason: string
): Promise<void> => {
  if (isCampaignTerminal(campaign)) return;
  await VoiceCallCampaign.updateOne(
    { _id: campaign._id, status: { $nin: terminalCampaignStatuses } },
    {
      $set: {
        status: 'cancelled',
        completedAt: new Date(),
        failureReason: reason.slice(0, 500),
        'attempts.$[queued].status': 'cancelled',
        'attempts.$[queued].endedAt': new Date(),
      },
    },
    { arrayFilters: [{ 'queued.status': 'queued' }] }
  );
  await VoiceCallCampaign.updateOne(
    { _id: campaign._id, 'conference.userLeg.status': 'queued' },
    { $set: { 'conference.userLeg.status': 'cancelled', 'conference.userLeg.endedAt': new Date() } }
  );
};

export const createVoiceCallCampaign = async (
  incidentId: string,
  source: 'manual_sos' | 'automatic_safety',
  providerOverride?: VoiceCallProvider
): Promise<IVoiceCallCampaign | null> => {
  const incident = await Incident.findById(incidentId);
  if (!incident || incident.status !== 'open') return null;

  const configuredProviderName = providerOverride?.name || getConfiguredProviderName();
  const [user, contacts] = await Promise.all([
    User.findById(incident.owner).select('phone'),
    TrustedContact.find({
      owner: incident.owner,
      isActive: true,
      voiceCallConsent: true,
      phone: { $exists: true, $ne: '' },
    }).sort({ priority: 1, createdAt: 1 }),
  ]);
  const eligibleContacts = selectEligibleContacts(contacts);
  const initiatorPhone = normalizePhoneNumber(user?.phone);
  const mode = resolveCallMode(configuredProviderName);

  const campaign = await VoiceCallCampaign.findOneAndUpdate(
    { incident: incident._id },
    {
      $setOnInsert: {
        incident: incident._id,
        owner: incident.owner,
        source,
        provider: configuredProviderName,
        mode,
        ...(mode === 'conference' && initiatorPhone
          ? {
              conference: {
                roomId: `SOS-${incident._id.toString().slice(-8).toUpperCase()}`,
                userLeg: { _id: new mongoose.Types.ObjectId(), phone: initiatorPhone, status: 'queued', retryCount: 0 },
                replayCount: 0,
                activeParticipants: 0,
                everConnected: false,
              },
            }
          : {}),
        status: initiatorPhone ? 'pending' : 'failed',
        initiatorPhone,
        acknowledgementDeadlineAt: incident.acknowledgementDeadlineAt,
        attempts: eligibleContacts.map((contact) => ({
          contact: contact._id,
          contactName: contact.name,
          phone: normalizePhoneNumber(contact.phone) || contact.phone,
          priority: contact.priority,
          status: initiatorPhone ? 'queued' : 'skipped',
          ...(!initiatorPhone
            ? {
                endedAt: new Date(),
                failureReason: 'A valid user phone number is required to start a voice call.',
              }
            : {}),
        })),
        ...(!initiatorPhone
          ? {
              completedAt: new Date(),
              failureReason: 'A valid user phone number is required to start a voice call.',
            }
          : {}),
        ...(!eligibleContacts.length && initiatorPhone
          ? {
              status: 'exhausted',
              completedAt: new Date(),
              failureReason: 'No active trusted contacts with valid phones and voice-call consent.',
            }
          : {}),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  return campaign;
};

export const incidentStillCallable = async (
  campaign: IVoiceCallCampaign
): Promise<{ callable: boolean; reason?: string }> => {
  const incident = await Incident.findOne({
    _id: campaign.incident,
    status: 'open',
  }).select('owner source acknowledgementDeadlineAt');
  if (!incident) return { callable: false, reason: 'Incident is no longer open.' };

  const now = new Date();
  if (incident.source === 'safety'
    && (!incident.acknowledgementDeadlineAt || incident.acknowledgementDeadlineAt > now)) {
    return { callable: false, reason: 'Acknowledgement period has not expired.' };
  }

  const supersedingIncident = await Incident.findOne({
    owner: campaign.owner,
    _id: { $ne: campaign.incident },
    status: { $in: ['open', 'acknowledged'] },
    incidentType: 'sos',
  }).select('_id');
  if (supersedingIncident) {
    return { callable: false, reason: 'A manual SOS has superseded this call campaign.' };
  }
  return { callable: true };
};

const markAttemptFailure = async (
  campaignId: string,
  attempt: IVoiceCallAttempt,
  status: 'no-answer' | 'busy' | 'failed' | 'skipped',
  reason: string,
  providerCallId?: string,
  expectedStatuses: VoiceCallAttemptStatus[] = [...activeAttemptStatuses, 'queued'],
  callbackAt?: Date
): Promise<boolean> => {
  const endedAt = new Date();
  const result = await updateAttempt(
    campaignId,
    attempt._id.toString(),
    expectedStatuses,
    {
      status,
      endedAt,
      failureReason: reason.slice(0, 500),
      ...(providerCallId ? { providerCallId } : {}),
      ...(callbackAt ? { callbackAt } : {}),
    }
  );
  if (result.modifiedCount === 0) return false;
  await updateNotificationLog(attempt, 'failed', providerCallId, reason);
  return true;
};

const markCampaignConnected = async (
  campaignId: string,
  attempt: IVoiceCallAttempt,
  providerCallId: string,
  callbackStatus?: string,
  expectedStatuses: VoiceCallAttemptStatus[] = activeAttemptStatuses,
  callbackAt?: Date
): Promise<boolean> => {
  const now = callbackAt || new Date();
  const result = await updateAttempt(
    campaignId,
    attempt._id.toString(),
    expectedStatuses,
    {
      status: 'connected',
      providerCallId,
      callbackAt: now,
      callbackStatus,
      endedAt: now,
      failureReason: undefined,
    },
    { status: 'connected', completedAt: now }
  );
  if (result.modifiedCount === 0) return false;
  await cancelQueuedAttempts(campaignId);
  await updateNotificationLog(attempt, 'connected', providerCallId);
  return true;
};

export const mapProviderStatus = (
  status: string,
  conversationDuration?: string | number
): 'initiated' | 'ringing' | 'in-progress' | 'connected' | 'no-answer' | 'busy' | 'failed' | null => {
  const normalized = status.trim().toLowerCase().replace(/_/g, '-');
  if (normalized === 'queued') return 'initiated';
  if (normalized === 'initiated') return 'initiated';
  if (normalized === 'ringing') return 'ringing';
  if (normalized === 'in-progress' || normalized === 'answered' || normalized === 'connected') {
    return 'in-progress';
  }
  if (normalized === 'completed') {
    const duration = parseConversationDuration(conversationDuration);
    if (duration === undefined) return 'in-progress';
    return duration > 0 ? 'connected' : 'failed';
  }
  if (normalized === 'busy') return 'busy';
  if (normalized === 'no-answer') return 'no-answer';
  if (normalized === 'failed' || normalized === 'canceled' || normalized === 'cancelled') return 'failed';
  return null;
};

const parseConversationDuration = (value: string | number | undefined): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error('Malformed Exotel callback conversation duration.');
    }
    return value;
  }
  if (typeof value !== 'string') {
    throw new Error('Malformed Exotel callback conversation duration.');
  }
  const normalized = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) {
    throw new Error('Malformed Exotel callback conversation duration.');
  }
  const duration = Number(normalized);
  if (!Number.isFinite(duration)) {
    throw new Error('Malformed Exotel callback conversation duration.');
  }
  return duration;
};

const callbackFingerprint = (payload: ExotelCallbackPayload, status: string): string => {
  const eventIdentity = payload.EventId || payload.event_id;
  const identity = eventIdentity
    ? { eventIdentity, callSid: payload.CallSid }
    : {
        callSid: payload.CallSid,
        status: status.trim().toLowerCase(),
        conversationDuration: payload.ConversationDuration ?? null,
        eventType: payload.EventType || null,
        providerUpdatedAt: payload.DateUpdated || null,
      };
  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
};

/**
 * Mongoose sub-documents keep `_id` on the prototype, so `{ ...attempt }` silently loses it and the
 * next `attempt._id.toString()` crashes. Always spread a plain object instead.
 */
export const plainAttempt = (attempt: IVoiceCallAttempt): IVoiceCallAttempt =>
  typeof (attempt as { toObject?: unknown }).toObject === 'function'
    ? ((attempt as unknown as { toObject: () => IVoiceCallAttempt }).toObject())
    : attempt;

export const isE164 = (value: string): boolean => /^\+\d{7,15}$/.test(value);

export const processVoiceCallCampaign = async (
  campaignId: string,
  providerOverride?: VoiceCallProvider
): Promise<void> => {
  const campaignAtStart = await VoiceCallCampaign.findById(campaignId);
  if (!campaignAtStart || isCampaignTerminal(campaignAtStart)) return;

  const provider = providerOverride || createProvider(campaignAtStart.provider);
  if (campaignAtStart.mode === 'conference') {
    await processConferenceCampaign(campaignId, provider);
    return;
  }

  for (let iteration = 0; iteration < campaignAtStart.attempts.length + 1; iteration += 1) {
    const campaign = await VoiceCallCampaign.findById(campaignId);
    if (!campaign || isCampaignTerminal(campaign)) return;

    const eligibility = await incidentStillCallable(campaign);
    if (!eligibility.callable) {
      if (eligibility.reason !== 'Acknowledgement period has not expired.') {
        await cancelCampaignDocument(campaign, eligibility.reason || 'Incident is no longer callable.');
      }
      return;
    }

    const activeAttempt = campaign.attempts.find((attempt) =>
      activeAttemptStatuses.includes(attempt.status)
    );
    if (activeAttempt) {
      return;
    }

    const attempt = campaign.attempts.find((candidate) => candidate.status === 'queued');
    if (!attempt) {
      await VoiceCallCampaign.updateOne(
        { _id: campaignId, status: { $in: ['pending', 'calling'] } },
        { $set: { status: 'exhausted', completedAt: new Date() } }
      );
      return;
    }

    const contact = await TrustedContact.findOne({
      _id: attempt.contact,
      owner: campaign.owner,
      isActive: true,
      voiceCallConsent: true,
    });
    if (!contact
      || !contact.phone?.trim()
      || !isValidPhoneNumber(contact.phone)
      || normalizePhoneNumber(contact.phone) !== attempt.phone) {
      await markAttemptFailure(
        campaignId,
        attempt,
        'skipped',
        'Contact is no longer active, has no valid phone, or has withdrawn voice-call consent.'
      );
      continue;
    }

    const user = await User.findById(campaign.owner).select('phone');
    const currentInitiatorPhone = normalizePhoneNumber(user?.phone);
    if (!currentInitiatorPhone || currentInitiatorPhone !== campaign.initiatorPhone) {
      await cancelCampaignDocument(campaign, 'The user phone number changed or is no longer available.');
      return;
    }

    const claim = await VoiceCallCampaign.updateOne(
      {
        _id: campaignId,
        status: { $in: ['pending', 'calling'] },
        attempts: { $elemMatch: { _id: attempt._id, status: 'queued' } },
      },
      {
        $set: {
          status: 'calling',
          startedAt: campaign.startedAt || new Date(),
          'attempts.$.status': 'initiating',
          'attempts.$.startedAt': new Date(),
        },
      }
    );
    if (claim.modifiedCount === 0) continue;

    let logEntry;
    try {
      logEntry = await NotificationLog.create({
        owner: campaign.owner,
        relatedIncident: campaign.incident,
        channel: 'voice',
        recipientName: attempt.contactName,
        recipientAddress: attempt.phone,
        notificationType: 'sos_alert',
        status: 'pending',
        attemptTime: new Date(),
      });
      await VoiceCallCampaign.updateOne(
        { _id: campaignId, 'attempts._id': attempt._id },
        { $set: { 'attempts.$.notificationLog': logEntry._id } }
      );
    } catch (error) {
      await markAttemptFailure(campaignId, attempt, 'failed', `Unable to record call attempt: ${errorMessage(error)}`);
      continue;
    }

    if (provider.name === 'exotel' && !isE164(currentInitiatorPhone)) {
      await markAttemptFailure(
        campaignId,
        { ...plainAttempt(attempt), notificationLog: logEntry._id } as IVoiceCallAttempt,
        'failed',
        'The user phone number must be in E.164 format for Exotel calling.'
      );
      continue;
    }
    if (provider.name === 'exotel' && !isE164(attempt.phone)) {
      await markAttemptFailure(
        campaignId,
        { ...plainAttempt(attempt), notificationLog: logEntry._id } as IVoiceCallAttempt,
        'skipped',
        'The contact phone number must be in E.164 format for Exotel calling.'
      );
      continue;
    }

    let result: StartCallResult;
    try {
      result = await provider.startCall({
        campaignId,
        attemptId: attempt._id.toString(),
        from: currentInitiatorPhone,
        to: attempt.phone,
        callbackUrl: process.env.EXOTEL_CALLBACK_URL || '',
        customField: provider.name === 'exotel'
          ? createExotelCallbackCustomField(campaignId, attempt._id.toString())
          : '',
      });
    } catch (error) {
      const reason = errorMessage(error);
      const failed = await markAttemptFailure(
        campaignId,
        { ...plainAttempt(attempt), notificationLog: logEntry._id } as IVoiceCallAttempt,
        'failed',
        reason
      );
      if (failed && error instanceof ExotelCallOutcomeUnknownError) {
        await VoiceCallCampaign.updateOne(
          { _id: campaignId, status: { $in: ['pending', 'calling'] } },
          {
            $set: {
              status: 'failed',
              completedAt: new Date(),
              failureReason: 'Provider outcome is unknown; sequential calling was stopped to avoid a duplicate call.',
            },
          }
        );
        await cancelQueuedAttempts(campaignId);
        return;
      }
      continue;
    }

    const savedAttempt = { ...plainAttempt(attempt), notificationLog: logEntry._id } as IVoiceCallAttempt;
    const normalizedStatus = result.status;
    if (provider.name === 'exotel') {
      const status = normalizedStatus === 'ringing'
        ? 'ringing'
        : normalizedStatus === 'in-progress' || normalizedStatus === 'connected'
          ? 'in-progress'
          : 'initiated';
      const started = await updateAttempt(
        campaignId,
        attempt._id.toString(),
        ['initiating'],
        {
          status,
          providerCallId: result.providerCallId,
        }
      );
      if (started.modifiedCount > 0) {
        await NotificationLog.updateOne(
          { _id: logEntry._id },
          {
            $set: {
              status: status === 'in-progress' ? 'ringing' : status,
              providerMessageId: result.providerCallId,
            },
          }
        );
      }

      const persistedCampaign = await VoiceCallCampaign.findById(campaignId);
      const persistedAttempt = persistedCampaign?.attempts.find(
        (candidate) => candidate._id.toString() === attempt._id.toString()
      );
      for (const pendingEvent of persistedAttempt?.pendingCallbackEvents || []) {
        if (pendingEvent.callSid !== result.providerCallId) {
          await VoiceCallCampaign.updateOne(
            { _id: campaignId, 'attempts._id': attempt._id },
            { $pull: { 'attempts.$.pendingCallbackEvents': { fingerprint: pendingEvent.fingerprint } } }
          );
          continue;
        }
        await handleExotelCallback({
          CallSid: pendingEvent.callSid,
          Status: pendingEvent.status,
          ConversationDuration: pendingEvent.conversationDuration,
          EventType: pendingEvent.eventType,
          CustomField: createExotelCallbackCustomField(campaignId, attempt._id.toString()),
        }, pendingEvent.fingerprint);
      }
      return;
    }

    if (normalizedStatus === 'connected') {
      await markCampaignConnected(campaignId, savedAttempt, result.providerCallId, normalizedStatus);
      return;
    }
    if (normalizedStatus === 'no-answer' || normalizedStatus === 'busy' || normalizedStatus === 'failed') {
      await markAttemptFailure(
        campaignId,
        savedAttempt,
        normalizedStatus,
        result.failureReason || `Mock/provider call ended with status ${normalizedStatus}.`,
        result.providerCallId
      );
      continue;
    }

    const status = normalizedStatus === 'ringing'
      ? 'ringing'
      : normalizedStatus === 'in-progress'
        ? 'in-progress'
        : 'initiated';
    const started = await updateAttempt(
      campaignId,
      attempt._id.toString(),
      ['initiating'],
      {
        status,
        providerCallId: result.providerCallId,
      }
    );
    if (started.modifiedCount > 0) {
      await NotificationLog.updateOne(
        { _id: logEntry._id },
        {
          $set: {
            status: status === 'in-progress' ? 'ringing' : status,
            providerMessageId: result.providerCallId,
          },
        }
      );
    }
    return;
  }
};

export const handleExotelCallback = async (
  payload: ExotelCallbackPayload,
  persistedFingerprint?: string
): Promise<void> => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Malformed Exotel callback payload.');
  }
  if (typeof payload.CallSid !== 'string' || !payload.CallSid.trim() || payload.CallSid.length > 256) {
    throw new Error('Exotel callback is missing a valid call identifier.');
  }
  const rawStatus = payload.Status || payload.CallStatus;
  if (typeof rawStatus !== 'string' || !rawStatus.trim() || rawStatus.length > 80) {
    throw new Error('Exotel callback is missing a valid status.');
  }
  if (payload.EventType !== undefined
    && (typeof payload.EventType !== 'string' || payload.EventType.length > 80)) {
    throw new Error('Malformed Exotel callback event type.');
  }
  // FR-03: record call duration on the call's notification log (best effort, never blocks the callback).
  if (payload.ConversationDuration !== undefined) {
    const seconds = Number(payload.ConversationDuration);
    if (Number.isFinite(seconds) && seconds >= 0) {
      await NotificationLog.updateOne(
        { channel: 'voice', providerMessageId: payload.CallSid.trim() },
        { $set: { deliveryDetail: `Call duration: ${Math.round(seconds)} s` } }
      ).catch(() => undefined);
    }
  }
  if ((payload.EventId !== undefined
      && (typeof payload.EventId !== 'string' || payload.EventId.length > 256))
    || (payload.event_id !== undefined
      && (typeof payload.event_id !== 'string' || payload.event_id.length > 256))
    || (payload.DateUpdated !== undefined
      && (typeof payload.DateUpdated !== 'string' || payload.DateUpdated.length > 80))) {
    throw new Error('Malformed Exotel callback event metadata.');
  }
  parseConversationDuration(payload.ConversationDuration);

  const signedIds = verifyCallbackCustomField(payload.CustomField);
  if (!signedIds) {
    throw new Error('Invalid Exotel callback authentication.');
  }

  const campaign = await VoiceCallCampaign.findById(signedIds.campaignId);
  if (!campaign || campaign.provider !== 'exotel') {
    throw new Error('Exotel callback does not match an active call campaign.');
  }
  if (campaign.mode === 'conference') {
    await handleConferenceCallback(campaign, signedIds.attemptId, payload, rawStatus);
    return;
  }
  const attempt = campaign.attempts.find(
    (candidate) => candidate._id.toString() === signedIds.attemptId
  ) || null;
  if (!attempt) {
    throw new Error('Exotel callback does not match an active call attempt.');
  }
  const normalizedCallSid = payload.CallSid.trim();
  const fingerprint = persistedFingerprint || callbackFingerprint(payload, rawStatus);
  const callbackAt = new Date();
  if (attempt.providerCallId && attempt.providerCallId !== normalizedCallSid) {
    throw new Error('Exotel callback does not match the provider call identifier.');
  }
  if (isCampaignTerminal(campaign) || terminalAttemptStatuses.includes(attempt.status)) return;
  const mappedStatus = mapProviderStatus(rawStatus, payload.ConversationDuration);
  if (!mappedStatus) {
    throw new Error('Malformed Exotel callback status.');
  }

  if (!attempt.providerCallId) {
    if (attempt.status !== 'initiating') {
      throw new Error('Exotel callback does not match an attempt awaiting its provider call identifier.');
    }
    const pendingEvent = {
      fingerprint,
      callSid: normalizedCallSid,
      status: rawStatus,
      ...(payload.ConversationDuration !== undefined
        ? { conversationDuration: String(payload.ConversationDuration) }
        : {}),
      ...(payload.EventType ? { eventType: payload.EventType } : {}),
    };
    const buffered = await VoiceCallCampaign.updateOne(
      {
        _id: campaign._id,
        status: { $nin: terminalCampaignStatuses },
        attempts: {
          $elemMatch: {
            _id: attempt._id,
            status: 'initiating',
            providerCallId: { $exists: false },
            callbackEventFingerprints: { $ne: fingerprint },
            'pendingCallbackEvents.fingerprint': { $ne: fingerprint },
          },
        },
      },
      { $addToSet: { 'attempts.$.pendingCallbackEvents': pendingEvent } }
    );
    if (buffered.modifiedCount > 0) return;

    const latest = await VoiceCallCampaign.findById(campaign._id);
    const latestAttempt = latest?.attempts.find(
      (candidate) => candidate._id.toString() === signedIds.attemptId
    );
    if (latestAttempt?.pendingCallbackEvents?.some((event) => event.fingerprint === fingerprint)) return;
    if (latestAttempt?.providerCallId === normalizedCallSid) {
      return handleExotelCallback(payload);
    }
    throw new Error('Exotel callback does not match an active call attempt.');
  }
  if (attempt.providerCallId !== normalizedCallSid) {
    throw new Error('Exotel callback does not match the provider call identifier.');
  }
  if (attempt.callbackEventFingerprints?.includes(fingerprint)) return;

  const currentRank: Record<VoiceCallAttemptStatus, number> = {
    queued: 0,
    initiating: 1,
    initiated: 2,
    ringing: 3,
    'in-progress': 4,
    connected: 5,
    'no-answer': 5,
    busy: 5,
    failed: 5,
    skipped: 5,
    cancelled: 5,
  };
  const callbackOptions = {
    fingerprint,
    providerCallId: normalizedCallSid,
  };

  if (mappedStatus === 'connected') {
    const updated = await updateAttempt(
      campaign._id.toString(),
      attempt._id.toString(),
      [attempt.status],
      {
        status: 'connected',
        providerCallId: normalizedCallSid,
        callbackAt,
        callbackStatus: rawStatus,
        endedAt: callbackAt,
        failureReason: undefined,
      },
      { status: 'connected', completedAt: callbackAt },
      callbackOptions
    );
    if (updated.modifiedCount === 0) return;
    await cancelQueuedAttempts(campaign._id.toString());
    await updateNotificationLog(attempt, 'connected', normalizedCallSid);
    return;
  }
  if (mappedStatus === 'failed' || mappedStatus === 'busy' || mappedStatus === 'no-answer') {
    const reason = mappedStatus === 'failed'
      ? `Exotel call ended without verified two-way connection (${rawStatus}).`
      : `Exotel call was ${mappedStatus}.`;
    const updated = await updateAttempt(
      campaign._id.toString(),
      attempt._id.toString(),
      [attempt.status],
      {
        status: mappedStatus,
        providerCallId: normalizedCallSid,
        callbackAt,
        callbackStatus: rawStatus,
        endedAt: callbackAt,
        failureReason: reason,
      },
      {},
      callbackOptions
    );
    if (updated.modifiedCount > 0) {
      await updateNotificationLog(attempt, 'failed', normalizedCallSid, reason);
      await processVoiceCallCampaign(campaign._id.toString());
    }
    return;
  }

  const nextStatus = currentRank[mappedStatus] > currentRank[attempt.status]
    ? mappedStatus
    : attempt.status;
  const updated = await updateAttempt(
    campaign._id.toString(),
    attempt._id.toString(),
    [attempt.status],
    {
      status: nextStatus,
      providerCallId: normalizedCallSid,
      callbackAt,
      callbackStatus: rawStatus,
    },
    {},
    callbackOptions
  );
  if (updated.modifiedCount > 0) {
    await NotificationLog.updateOne(
      { _id: attempt.notificationLog },
      {
        $set: {
          status: nextStatus === 'in-progress' ? 'ringing' : nextStatus,
          providerMessageId: normalizedCallSid,
        },
      }
    );
  }
};

export const cancelVoiceCallCampaign = async (
  incidentId: string,
  reason: string
): Promise<void> => {
  const campaign = await VoiceCallCampaign.findOne({ incident: incidentId });
  if (campaign) await cancelCampaignDocument(campaign, reason);
};

export const cancelSupersededSafetyIncidents = async (ownerId: string): Promise<void> => {
  const now = new Date();
  const superseded = await Incident.find({
    owner: ownerId,
    source: 'safety',
    status: { $in: ['open', 'acknowledged'] },
  }).select('_id');
  if (!superseded.length) return;

  await Incident.updateMany(
    { _id: { $in: superseded.map((incident) => incident._id) }, status: { $in: ['open', 'acknowledged'] } },
    { $set: { status: 'cancelled', resolutionTime: now } }
  );
  await VoiceCallCampaign.updateMany(
    { incident: { $in: superseded.map((incident) => incident._id) }, status: { $nin: terminalCampaignStatuses } },
    {
      $set: {
        status: 'cancelled',
        completedAt: now,
        failureReason: 'Superseded by a manual SOS.',
        'attempts.$[queued].status': 'cancelled',
        'attempts.$[queued].endedAt': now,
      },
    },
    { arrayFilters: [{ 'queued.status': 'queued' }] }
  );
};

const runPendingVoiceCallCampaigns = async (): Promise<void> => {
  const now = new Date();
  const dueSafetyIncidents = await Incident.find({
    source: 'safety',
    status: 'open',
    acknowledgementDeadlineAt: { $lte: now },
  }).select('_id');

  for (const incident of dueSafetyIncidents) {
    try {
      await createVoiceCallCampaign(incident._id.toString(), 'automatic_safety');
    } catch (error) {
      console.error(`[VoiceCall] Could not create campaign for safety incident ${incident._id}:`, errorMessage(error));
    }
  }

  const pendingManualSosIncidents = await Incident.find({
    source: 'manual',
    incidentType: 'sos',
    status: 'open',
    voiceCallCampaignRequested: true,
  }).select('_id').limit(50);
  for (const incident of pendingManualSosIncidents) {
    try {
      await createVoiceCallCampaign(incident._id.toString(), 'manual_sos');
    } catch (error) {
      console.error(`[VoiceCall] Could not recover manual SOS ${incident._id}:`, errorMessage(error));
    }
  }

  const initiationCutoff = new Date(now.getTime() - 2 * 60_000);
  const uncertainCampaigns = await VoiceCallCampaign.find({
    status: 'calling',
    mode: { $ne: 'conference' },
    'attempts.status': 'initiating',
    'attempts.providerCallId': { $exists: false },
  }).limit(50);
  for (const campaign of uncertainCampaigns) {
    const attempt = campaign.attempts.find((candidate) =>
      candidate.status === 'initiating'
      && !candidate.providerCallId
      && candidate.startedAt
      && candidate.startedAt <= initiationCutoff
    );
    if (!attempt) continue;

    const reason = 'Provider outcome is unknown after restart; automatic retry was stopped to avoid a duplicate call.';
    const failed = await VoiceCallCampaign.updateOne(
      {
        _id: campaign._id,
        status: 'calling',
        attempts: { $elemMatch: { _id: attempt._id, status: 'initiating' } },
      },
      {
        $set: {
          status: 'failed',
          completedAt: now,
          failureReason: reason,
          'attempts.$.status': 'failed',
          'attempts.$.endedAt': now,
          'attempts.$.failureReason': reason,
        },
      }
    );
    if (failed.modifiedCount > 0) {
      await cancelQueuedAttempts(campaign._id.toString());
      await updateNotificationLog(attempt, 'failed', undefined, reason);
    }
  }

  if (process.env.NODE_ENV === 'production'
    && process.env.VOICE_CALL_PROVIDER?.trim().toLowerCase() === 'exotel'
    && process.env.EXOTEL_LIVE_CALLS_ENABLED === 'true') {
    const activeExotelCampaigns = await VoiceCallCampaign.find({
      provider: 'exotel',
      status: 'calling',
      mode: { $ne: 'conference' },
      'attempts.status': { $in: ['initiated', 'ringing', 'in-progress'] },
    }).sort({ updatedAt: 1 }).limit(50);
    const exotelProvider = new ExotelConnectProvider();
    for (const campaign of activeExotelCampaigns) {
      const activeAttempt = campaign.attempts.find((attempt) =>
        activeAttemptStatuses.includes(attempt.status) && Boolean(attempt.providerCallId)
      );
      if (!activeAttempt?.providerCallId || !exotelProvider.getCallStatus) continue;
      try {
        const status = await exotelProvider.getCallStatus(activeAttempt.providerCallId);
        await handleExotelCallback({
          CallSid: status.providerCallId,
          Status: status.status,
          ConversationDuration: status.conversationDuration,
          CustomField: createExotelCallbackCustomField(
            campaign._id.toString(),
            activeAttempt._id.toString()
          ),
        });
      } catch (error) {
        console.error(
          `[VoiceCall] Could not reconcile Exotel call ${activeAttempt.providerCallId}:`,
          errorMessage(error)
        );
      } finally {
        try {
          await VoiceCallCampaign.updateOne(
            { _id: campaign._id, 'attempts._id': activeAttempt._id },
            { $set: { 'attempts.$.lastStatusCheckAt': new Date() } }
          );
        } catch (error) {
          console.error(`[VoiceCall] Could not persist poll time for campaign ${campaign._id}:`, errorMessage(error));
        }
      }
    }
  }

  try {
    await reconcileConferenceCampaigns();
  } catch (error) {
    console.error('[Conference] Reconcile failed:', errorMessage(error));
  }

  const campaigns = await VoiceCallCampaign.find({
    status: { $in: ['pending', 'calling'] },
    $or: [
      { source: 'manual_sos' },
      { acknowledgementDeadlineAt: { $lte: now } },
      { acknowledgementDeadlineAt: { $exists: false } },
    ],
  }).select('_id');

  for (const campaign of campaigns) {
    try {
      await processVoiceCallCampaign(campaign._id.toString());
    } catch (error) {
      console.error(`[VoiceCall] Campaign ${campaign._id} processing failed:`, errorMessage(error));
    }
  }
};

let pendingCampaignSweepRunning = false;

export const processPendingVoiceCallCampaigns = async (): Promise<void> => {
  if (pendingCampaignSweepRunning) return;
  pendingCampaignSweepRunning = true;
  try {
    await runPendingVoiceCallCampaigns();
  } finally {
    pendingCampaignSweepRunning = false;
  }
};