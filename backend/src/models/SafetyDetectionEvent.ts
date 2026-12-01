import mongoose, { Document, Schema } from 'mongoose';
import { SafetySignalKey } from './SafetyAssessment';

export interface ISafetyDetectionEvent extends Document {
  eventKey: string;
  owner: mongoose.Types.ObjectId;
  journey: mongoose.Types.ObjectId;
  signal: SafetySignalKey | 'overall';
  level: 'moderate' | 'high' | 'critical';
  concern: number;
  message: string;
  detectedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const safetyDetectionEventSchema = new Schema<ISafetyDetectionEvent>(
  {
    eventKey: { type: String, required: true, unique: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    journey: { type: Schema.Types.ObjectId, ref: 'Journey', required: true, index: true },
    signal: { type: String, enum: ['checkIn', 'eta', 'gps', 'movement', 'connectivity', 'overall'], required: true },
    level: { type: String, enum: ['moderate', 'high', 'critical'], required: true },
    concern: { type: Number, min: 0, max: 100, required: true },
    message: { type: String, required: true, maxlength: 500 },
    detectedAt: { type: Date, required: true, index: true },
  },
  { timestamps: true }
);

safetyDetectionEventSchema.index({ owner: 1, detectedAt: -1 });
safetyDetectionEventSchema.index({ owner: 1, journey: 1, detectedAt: -1 });

export default mongoose.model<ISafetyDetectionEvent>('SafetyDetectionEvent', safetyDetectionEventSchema);
