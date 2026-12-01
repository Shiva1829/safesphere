export const buildVoiceConsentUrl = (frontendUrl: string, rawToken: string): string => {
  if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
    throw new Error('Voice-call consent token must be 64 hexadecimal characters.');
  }

  const url = new URL(`/contact-consent/${encodeURIComponent(rawToken)}`, frontendUrl);
  return url.toString();
};
