import mongoose, { Document, Schema } from 'mongoose';

export type VoiceCallCampaignStatus =
  | 'pending'
  | 'calling'
  | 'connected'
  | 'exhausted'
  | 'cancelled'
  | 'failed';

export type VoiceCallAttemptStatus =
  | 'queued'
  | 'initiating'
  | 'initiated'
  | 'ringing'
  | 'in-progress'
  | 'connected'
  | 'no-answer'
  | 'busy'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface IVoiceCallAttempt {
  _id: mongoose.Types.ObjectId;
  contact: mongoose.Types.ObjectId;
  contactName: string;
  phone: string;
  priority: number;
  status: VoiceCallAttemptStatus;
  providerCallId?: string;
  notificationLog?: mongoose.Types.ObjectId;
  startedAt?: Date;
  endedAt?: Date;
  callbackAt?: Date;
  lastStatusCheckAt?: Date;
  callbackStatus?: string;
  callbackEventFingerprints?: string[];
  pendingCallbackEvents?: Array<{
    fingerprint: string;
    callSid: string;
    status: string;
    conversationDuration?: string;
    eventType?: string;
  }>;
  failureReason?: string;
  /** Conference mode: automatic redial bookkeeping. */
  retryCount?: number;
  nextRetryAt?: Date;
  /** Conference mode: when this leg joined the conference bridge. */
  joinedAt?: Date;
}

export interface IConferenceLeg {
  _id: mongoose.Types.ObjectId;
  phone: string;
  status: VoiceCallAttemptStatus;
  providerCallId?: string;
  startedAt?: Date;
  joinedAt?: Date;
  endedAt?: Date;
  callbackStatus?: string;
  failureReason?: string;
  retryCount?: number;
  nextRetryAt?: Date;
}

export interface IConferenceState {
  /** Human-readable room reference shown on the dashboard. */
  roomId: string;
  userLeg: IConferenceLeg;
  announcementPlayedAt?: Date;
  replayCount: number;
  lastReplayAt?: Date;
  activeParticipants: number;
  everConnected: boolean;
}

export interface IVoiceCallCampaign extends Document {
  incident: mongoose.Types.ObjectId;
  owner: mongoose.Types.ObjectId;
  source: 'manual_sos' | 'automatic_safety';
  provider: 'mock' | 'exotel' | 'twilio';
  status: VoiceCallCampaignStatus;
  /** 'sequential' = original two-party escalation; 'conference' = bridge user + contacts together. */
  mode: 'sequential' | 'conference';
  conference?: IConferenceState;
  initiatorPhone?: string;
  failureReason?: string;
  acknowledgementDeadlineAt?: Date;
  attempts: IVoiceCallAttempt[];
  startedAt?: Date;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const voiceCallAttemptSchema = new Schema<IVoiceCallAttempt>(
  {
    contact: { type: Schema.Types.ObjectId, ref: 'TrustedContact', required: true },
    contactName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    priority: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: [
        'queued',
        'initiating',
        'initiated',
        'ringing',
        'in-progress',
        'connected',
        'no-answer',
        'busy',
        'failed',
        'skipped',
        'cancelled',
      ],
      default: 'queued',
      required: true,
    },
    providerCallId: { type: String },
    notificationLog: { type: Schema.Types.ObjectId, ref: 'NotificationLog' },
    startedAt: { type: Date },
    endedAt: { type: Date },
    callbackAt: { type: Date },
    lastStatusCheckAt: { type: Date },
    callbackStatus: { type: String },
    callbackEventFingerprints: { type: [String], default: [] },
    pendingCallbackEvents: {
      type: [{
        fingerprint: { type: String, required: true },
        callSid: { type: String, required: true },
        status: { type: String, required: true },
        conversationDuration: { type: String },
        eventType: { type: String },
      }],
      default: [],
    },
    failureReason: { type: String, maxlength: 500 },
    retryCount: { type: Number, default: 0 },
    nextRetryAt: { type: Date },
    joinedAt: { type: Date },
  },
  { timestamps: false }
);

const conferenceLegSchema = new Schema<IConferenceLeg>({
  phone: { type: String, required: true },
  status: { type: String, default: 'queued' },
  providerCallId: { type: String },
  startedAt: { type: Date },
  joinedAt: { type: Date },
  endedAt: { type: Date },
  callbackStatus: { type: String },
  failureReason: { type: String, maxlength: 500 },
  retryCount: { type: Number, default: 0 },
  nextRetryAt: { type: Date },
});

const conferenceStateSchema = new Schema<IConferenceState>(
  {
    roomId: { type: String, required: true },
    userLeg: { type: conferenceLegSchema, required: true },
    announcementPlayedAt: { type: Date },
    replayCount: { type: Number, default: 0 },
    lastReplayAt: { type: Date },
    activeParticipants: { type: Number, default: 0 },
    everConnected: { type: Boolean, default: false },
  },
  { _id: false }
);

const voiceCallCampaignSchema = new Schema<IVoiceCallCampaign>(
  {
    incident: {
      type: Schema.Types.ObjectId,
      ref: 'Incident',
      required: true,
      unique: true,
    },
    owner: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    source: {
      type: String,
      enum: ['manual_sos', 'automatic_safety'],
      required: true,
    },
    provider: {
      type: String,
      enum: ['mock', 'exotel', 'twilio'],
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'calling', 'connected', 'exhausted', 'cancelled', 'failed'],
      default: 'pending',
      required: true,
      index: true,
    },
    mode: { type: String, enum: ['sequential', 'conference'], default: 'sequential', required: true },
    conference: { type: conferenceStateSchema },
    initiatorPhone: { type: String, trim: true },
    failureReason: { type: String, maxlength: 500 },
    acknowledgementDeadlineAt: { type: Date },
    attempts: { type: [voiceCallAttemptSchema], default: [] },
    startedAt: { type: Date },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

voiceCallCampaignSchema.index({ status: 1, acknowledgementDeadlineAt: 1 });
voiceCallCampaignSchema.index({ 'attempts.providerCallId': 1 }, { sparse: true });

export default mongoose.model<IVoiceCallCampaign>('VoiceCallCampaign', voiceCallCampaignSchema);
