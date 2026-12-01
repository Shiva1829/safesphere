import mongoose, { Document, Schema } from 'mongoose';
import { VoiceCallAttemptStatus } from './VoiceCallCampaign';

export interface IMockVoiceCallTestCampaign extends Document {
  testKey: string;
  owner: mongoose.Types.ObjectId;
  contact: mongoose.Types.ObjectId;
  contactName: string;
  phone: string;
  priority: number;
  providerCallId: string;
  status: VoiceCallAttemptStatus;
  failureReason?: string;
  startedAt: Date;
  completedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const mockVoiceCallTestCampaignSchema = new Schema<IMockVoiceCallTestCampaign>(
  {
    testKey: { type: String, required: true, unique: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    contact: { type: Schema.Types.ObjectId, ref: 'TrustedContact', required: true },
    contactName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    priority: { type: Number, required: true, min: 1 },
    providerCallId: { type: String, required: true },
    status: {
      type: String,
      enum: ['connected', 'no-answer', 'busy', 'failed'],
      required: true,
    },
    failureReason: { type: String, maxlength: 500 },
    startedAt: { type: Date, required: true },
    completedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export default mongoose.model<IMockVoiceCallTestCampaign>(
  'MockVoiceCallTestCampaign',
  mockVoiceCallTestCampaignSchema
);
