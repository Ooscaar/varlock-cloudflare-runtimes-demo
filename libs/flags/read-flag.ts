export function readFlag(name: string): boolean {
  return (process.env.FEATURE_FLAGS ?? '').split(',').includes(name);
}
