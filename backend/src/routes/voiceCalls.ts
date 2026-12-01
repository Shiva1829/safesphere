import { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middleware/auth';
import { ApiError } from '../middleware/errorHandler';
import Incident from '../models/Incident';
import { requeueMissingParticipants } from '../services/conferenceCallService';
import { handleSmsStatusCallback, handleTwilioStatusCallback, startEmergencyVoice } from '../services/emergencyDispatchService';
import { processVoiceCallCampaign, createVoiceCallCampaign } from '../services/voiceCallService';

const openOwnedIncident = async (req: AuthRequest): Promise<string> => {
  const id = req.body?.incidentId;
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) throw new ApiError('A valid incidentId is required.', 400);
  const incident = await Incident.findOne({ _id: id, owner: req.user!._id, status: 'open' }).select('_id');
  if (!incident) throw new ApiError('No open emergency found for this incidentId.', 404);
  return id;
};

/** POST /api/v1/voice-calls/emergency — (re)start the emergency voice workflow for an open SOS. */
export const startEmergencyCalls = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const id = await openOwnedIncident(req);
    void startEmergencyVoice(id).catch((e) => console.error('[VoiceCall] start failed:', e));
    res.status(202).json({ success: true, message: 'Emergency calls are being placed.' });
  } catch (err) { next(err); }
};

/** POST /api/v1/voice-calls/conference — create the conference or bring missing participants in. */
export const joinConference = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const id = await openOwnedIncident(req);
    await createVoiceCallCampaign(id, 'manual_sos');
    const result = await requeueMissingParticipants(id);
    void startEmergencyVoice(id).catch((e) => console.error('[Conference] join failed:', e));
    res.status(202).json({ success: true, ...result, message: 'Conference participants are being dialled.' });
  } catch (err) { next(err); }
};

/** POST /api/v1/voice-calls/replay-alert — people not on the call are redialled and hear the announcement. */
export const replayAlert = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const id = await openOwnedIncident(req);
    const result = await requeueMissingParticipants(id);
    const { default: VoiceCallCampaign } = await import('../models/VoiceCallCampaign');
    const campaign = await VoiceCallCampaign.findOne({ incident: id }).select('_id');
    if (campaign) void processVoiceCallCampaign(campaign._id.toString()).catch(() => undefined);
    res.status(202).json({
      success: true, ...result,
      message: result.requeued
        ? 'Announcement will play to participants as they rejoin. People already on the call are not interrupted.'
        : 'Everyone reachable is already on the call.',
    });
  } catch (err) { next(err); }
};

/** POST /api/callbacks/exotel/sms — Exotel SMS delivery receipts (signed CustomField). */
export const exotelSmsCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await handleSmsStatusCallback((req.body ?? {}) as Record<string, unknown>);
    res.status(200).end();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid SMS callback')) {
      next(new ApiError('Invalid SMS callback authentication.', 403));
      return;
    }
    if (error instanceof Error && error.message.startsWith('SMS callback does not match')) {
      next(new ApiError('SMS callback does not match a notification.', 404));
      return;
    }
    next(error);
  }
};

/** POST /api/callbacks/twilio/sms — Twilio delivery receipts (X-Twilio-Signature verified). */
export const twilioSmsCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await handleTwilioStatusCallback(
      (req.body ?? {}) as Record<string, unknown>,
      req.headers['x-twilio-signature']
    );
    res.status(200).end();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid SMS callback')) {
      next(new ApiError('Invalid SMS callback authentication.', 403));
      return;
    }
    if (error instanceof Error && error.message.startsWith('SMS callback does not match')) {
      next(new ApiError('SMS callback does not match a notification.', 404));
      return;
    }
    next(error);
  }
};
