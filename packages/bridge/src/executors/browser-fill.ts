import type { BrowserConfig, FillStep } from "../types.js";

interface BrowserFillResult {
  readonly success: boolean;
  readonly message: string;
}

function isDomainAllowed(url: string, allowedDomains: readonly string[]): boolean {
  try {
    const parsed = new URL(url);
    return allowedDomains.some((domain) => parsed.hostname === domain);
  } catch {
    return false;
  }
}

function validateSteps(steps: readonly FillStep[]): void {
  const validActions = new Set(["fill", "click", "submit"]);
  for (const step of steps) {
    if (!validActions.has(step.action)) {
      throw new Error(`Invalid action: ${step.action}`);
    }
    if (!step.selector) {
      throw new Error("Step missing selector");
    }
  }
}

// eslint-disable-next-line @typescript-eslint/require-await -- will be async when CDP is implemented
export async function executeBrowserFill(
  config: BrowserConfig,
  credential: string,
  allowedDomains: readonly string[],
  _cdpPort: number,
): Promise<BrowserFillResult> {
  if (!isDomainAllowed(config.url, allowedDomains)) {
    throw new Error(`Domain not in allowlist: ${config.url}`);
  }

  validateSteps(config.steps);

  // TODO: implement CDP over pipe — see plan §Bridge browser-fill executor

  void credential;

  return {
    success: false,
    message: "Browser-fill executor not yet implemented",
  };
}
