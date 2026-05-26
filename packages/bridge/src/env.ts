export function minimalEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  if (process.env.PATH) {
    env.PATH = process.env.PATH;
  }
  if (process.env.HOME) {
    env.HOME = process.env.HOME;
  }
  if (process.env.LANG) {
    env.LANG = process.env.LANG;
  }
  return { ...env, ...extra };
}
