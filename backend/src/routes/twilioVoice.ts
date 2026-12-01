/**
 * twilioVoice.ts — the two endpoints Twilio calls during an emergency call:
 *   POST /api/twilio/voice/conference?room=SOS-XXXX   → TwiML: announcement, then join the room
 *   POST /api/callbacks/twilio/voice?cf=<signed id>   → call status (ringing / answered / completed …)
 * Both are authenticated with Twilio's X-Twilio-Signature (HMAC-SHA1 with the account auth token over
 * the exact public URL + POST fields). The status callback is also bound to a call via our own signed id.
 */
import { NextFunction, Request, Response } from 'express';
import { ApiError } from '../middleware/errorHandler';
import Incident from '../models/Incident';
import User from '../models/User';
import VoiceCallCampaign from '../models/VoiceCallCampaign';
import { handleExotelCallback } from '../services/voiceCallService';
import { isSafeRoom } from '../services/voiceCallProviders/TwilioVoiceProvider';
import { verifyTwilioSignature } from '../services/twilioSmsService';

const xmlEscape = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Public URL Twilio signed: configured public origin + the path/query Twilio actually requested. */
const signedUrl = (base: string | undefined, req: Request): string | undefined => {
  if (!base) return undefined;
  try { return new URL(base).origin + req.originalUrl; } catch { return undefined; }
};

const body = (req: Request): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};

export const DEFAULT_ANNOUNCEMENT =
  'Emergency Alert from SafeSphere. An emergency SOS has been activated by {name}. '
  + 'The user may be in danger and requires immediate assistance. '
  + "The user's current location is available through the emergency SMS and live tracking link. "
  + 'Please stay connected and coordinate assistance.';

const twiml = (res: Response, inner: string): void => {
  res.status(200).type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`);
};

export const twilioConferenceTwiml = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!verifyTwilioSignature(req.headers['x-twilio-signature'], signedUrl(process.env.TWILIO_PUBLIC_URL, req), body(req))) {
      next(new ApiError('Invalid Twilio request signature.', 403));
      return;
    }
    const room = req.query.room;
    if (!isSafeRoom(room)) { next(new ApiError('Invalid conference room.', 400)); return; }

    const campaign = await VoiceCallCampaign.findOne({ 'conference.roomId': room }).select('owner incident');
    if (!campaign) { twiml(res, '<Say>This emergency call is no longer available.</Say><Hangup/>'); return; }
    const incident = await Incident.findById(campaign.incident).select('status');
    if (!incident || !['open', 'acknowledged'].includes(incident.status)) {
      twiml(res, '<Say>This emergency has been resolved. Thank you.</Say><Hangup/>');
      return;
    }
    const user = await User.findById(campaign.owner).select('name');
    const name = (user?.name || 'a SafeSphere user').replace(/[^\p{L}\p{N} .'-]/gu, '').slice(0, 60) || 'a SafeSphere user';
    const template = process.env.TWILIO_VOICE_ANNOUNCEMENT?.trim() || DEFAULT_ANNOUNCEMENT;
    const text = template.replace('{name}', name).slice(0, 1000);

    twiml(
      res,
      `<Say voice="alice" language="en-IN">${xmlEscape(text)}</Say>`
      + '<Dial><Conference beep="false" startConferenceOnEnter="true" endConferenceOnExit="false" waitUrl="">'
      + `${xmlEscape(room)}</Conference></Dial>`
    );
  } catch (err) {
    next(err);
  }
};

export const twilioVoiceStatusCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!verifyTwilioSignature(req.headers['x-twilio-signature'], signedUrl(process.env.TWILIO_CALLBACK_URL, req), body(req))) {
      next(new ApiError('Invalid Twilio request signature.', 403));
      return;
    }
    const b = body(req);
    const status = String(b.CallStatus || '');
    const duration = b.CallDuration !== undefined ? String(b.CallDuration) : undefined;
    await handleExotelCallback({
      CallSid: String(b.CallSid || ''),
      Status: status,
      ConversationDuration: duration,
      CustomField: typeof req.query.cf === 'string' ? req.query.cf : undefined,
      EventType: status,
      EventId: `${b.CallSid}:${status}:${b.SequenceNumber ?? ''}`,
      DateUpdated: b.Timestamp ? String(b.Timestamp) : undefined,
    });
    res.status(200).end();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid Exotel callback')) {
      next(new ApiError('Invalid callback authentication.', 403));
      return;
    }
    if (error instanceof Error && error.message.startsWith('Exotel callback does not match')) {
      next(new ApiError('Callback does not match an active call.', 403));
      return;
    }
    if (error instanceof Error && (error.message.startsWith('Exotel callback is missing') || error.message.startsWith('Malformed Exotel callback'))) {
      next(new ApiError('Malformed call callback.', 400));
      return;
    }
    next(error);
  }
};
