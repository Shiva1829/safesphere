export const extractConsentToken = (pathToken, search) =>
  pathToken ?? new URLSearchParams(search).get('token') ?? '';

export const createConsentRequestBody = (token, decision) => ({ token, decision });
