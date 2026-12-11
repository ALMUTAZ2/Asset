export function isProductionRuntime(): boolean {
  return process.env.VERCEL_ENV === 'production' || process.env.LOCAL_SERVER === 'true';
}
