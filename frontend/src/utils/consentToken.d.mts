export function extractConsentToken(pathToken: string | undefined, search: string): string;

export function createConsentRequestBody(
  token: string,
  decision: 'confirm' | 'decline'
): { token: string; decision: 'confirm' | 'decline' };
