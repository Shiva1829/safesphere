import type {
  ProviderCallStatus,
  StartCallInput,
  StartCallResult,
  VoiceCallProvider,
} from '../voiceCallService';

export default class MockVoiceCallProvider implements VoiceCallProvider {
  readonly name = 'mock' as const;

  constructor(private readonly simulatedStatus: ProviderCallStatus = 'no-answer') {}

  async startCall(input: StartCallInput): Promise<StartCallResult> {
    return {
      providerCallId: `mock-${input.campaignId}-${input.attemptId}`,
      status: this.simulatedStatus,
      ...(this.simulatedStatus === 'no-answer'
        || this.simulatedStatus === 'busy'
        || this.simulatedStatus === 'failed'
        ? { failureReason: `Mock provider simulated ${this.simulatedStatus}; no phone call was placed.` }
        : {}),
    };
  }
}
