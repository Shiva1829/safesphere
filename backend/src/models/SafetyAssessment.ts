import mongoose, { Document, Schema } from 'mongoose';

export type SafetySignalKey =
  | 'checkIn'
  | 'eta'
  | 'gps'
  | 'movement'
  | 'connectivity';

export interface ISafetySignal {
  key: SafetySignalKey;
  label: string;
  available: boolean;
  concern: number | null;
  status: string;
  reason: string;
  observedAt?: Date;
}

export interface ISafetyAssessment extends Document {
  assessmentKey: string;
  owner: mongoose.Types.ObjectId;
  journey: mongoose.Types.ObjectId;
  journeyStatus: string;
  score: number | null;
  band: 'low' | 'moderate' | 'high' | 'critical' | 'unavailable';
  confidence: number;
  weights: Record<SafetySignalKey, number>;
  signals: ISafetySignal[];
  reasons: string[];
  evaluatedAt: Date;
  stateKey: string;
  createdAt: Date;
  updatedAt: Date;
}

const signalSchema = new Schema<ISafetySignal>(
  {
    key: { type: String, enum: ['checkIn', 'eta', 'gps', 'movement', 'connectivity'], required: true },
    label: { type: String, required: true },
    available: { type: Boolean, required: true },
    concern: { type: Number, min: 0, max: 100, default: null },
    status: { type: String, required: true },
    reason: { type: String, required: true },
    observedAt: { type: Date },
  },
  { _id: false }
);

const safetyAssessmentSchema = new Schema<ISafetyAssessment>(
  {
    assessmentKey: { type: String, required: true, unique: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    journey: { type: Schema.Types.ObjectId, ref: 'Journey', required: true, index: true },
    journeyStatus: { type: String, required: true },
    score: { type: Number, min: 0, max: 100, default: null },
    band: { type: String, enum: ['low', 'moderate', 'high', 'critical', 'unavailable'], required: true },
    confidence: { type: Number, min: 0, max: 100, required: true },
    weights: {
      checkIn: { type: Number, required: true },
      eta: { type: Number, required: true },
      gps: { type: Number, required: true },
      movement: { type: Number, required: true },
      connectivity: { type: Number, required: true },
    },
    signals: { type: [signalSchema], required: true },
    reasons: { type: [String], required: true },
    evaluatedAt: { type: Date, required: true, index: true },
    stateKey: { type: String, required: true },
  },
  { timestamps: true }
);

safetyAssessmentSchema.index({ owner: 1, journey: 1, evaluatedAt: -1 });
safetyAssessmentSchema.index({ owner: 1, evaluatedAt: -1 });

export default mongoose.model<ISafetyAssessment>('SafetyAssessment', safetyAssessmentSchema);
