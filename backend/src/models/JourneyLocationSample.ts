import mongoose, { Document, Schema } from 'mongoose';

export interface IJourneyLocationSample extends Document {
  owner: mongoose.Types.ObjectId;
  journey: mongoose.Types.ObjectId;
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: Date;
  receivedAt: Date;
  expiresAt: Date;
}

const journeyLocationSampleSchema = new Schema<IJourneyLocationSample>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    journey: { type: Schema.Types.ObjectId, ref: 'Journey', required: true, index: true },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 },
    accuracy: { type: Number, required: true, min: 0 },
    capturedAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

journeyLocationSampleSchema.index({ journey: 1, capturedAt: 1 }, { unique: true });
journeyLocationSampleSchema.index({ journey: 1, capturedAt: -1 });
journeyLocationSampleSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model<IJourneyLocationSample>('JourneyLocationSample', journeyLocationSampleSchema);
