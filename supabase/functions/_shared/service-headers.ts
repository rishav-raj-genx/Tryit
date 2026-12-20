export function serviceHeaders(serviceKey: string, memberToken?: string): Record<string, string> {
  if (serviceKey.startsWith('sb_publishable_')) throw new Error('A server service credential is required.');
  const bearer = memberToken ?? (serviceKey.startsWith('sb_secret_') ? null : serviceKey);
  return { apikey: serviceKey, ...(bearer === null ? {} : { Authorization: `Bearer ${bearer}` }) };
}

export function isServiceRequest(request: Request, serviceKey: string): boolean {
  if (serviceKey.startsWith('sb_publishable_')) return false;
  return serviceKey.startsWith('sb_secret_')
    ? request.headers.get('apikey') === serviceKey
    : request.headers.get('authorization') === `Bearer ${serviceKey}`;
}
