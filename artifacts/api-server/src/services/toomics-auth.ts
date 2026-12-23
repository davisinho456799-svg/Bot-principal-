import type { Page } from "playwright";

export type AuthState = "confirmed" | "rejected" | "unknown" | "manual_verification";

const allowed = new Set(["https://global.toomics.com", "https://www.toomics.com", "https://toomics.com"]);

export function trustedOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && allowed.has(url.origin);
  } catch { return false; }
}

// A visible account sign-out action is positive UI evidence, not a server guarantee.
export async function signedIn(page: Page) {
  if (!trustedOrigin(page.url())) return false;
  // A login dialog overrides any leftover navigation link from an older session.
  if (await page.locator('input[type="password"]:visible').count().catch(() => 1)) return false;
  const origin = new URL(page.url()).origin;
  if (!trustedOrigin(origin)) return false;
  return page.locator('a[href*="/logout"]:visible, form[action*="/logout"] button:visible')
    .evaluateAll((nodes, expected) => location.origin === expected && nodes.some(node => {
      const target = node instanceof HTMLAnchorElement ? node.href : node.closest("form")?.action;
      if (!target) return false;
      const url = new URL(target);
      return !url.username && !url.password && url.origin === expected && /\/logout\/?$/i.test(url.pathname);
    }), origin).catch(() => false);
}

export function authState(post: string, failed: boolean, positive: boolean): AuthState {
  if (post === "captcha-detectado") return "manual_verification";
  if (failed) return "unknown";
  if (post === "mensagem-de-erro-detectada") return "rejected";
  return positive && post === "campo-de-senha-oculto-sem-erro" ? "confirmed" : "unknown";
}

export const authLabels: Record<AuthState, string> = {
  confirmed: "login confirmado",
  rejected: "login recusado",
  unknown: "login não confirmado",
  manual_verification: "verificação manual detectada",
};

export class AuthenticationStopped extends Error {
  constructor(readonly state: AuthState) {
    super(authLabels[state]);
  }
}

export function requireSession(state: AuthState) {
  if (state !== "confirmed") throw new AuthenticationStopped(state);
}

export async function checkAccessPage(page: Page) {
  if (!trustedOrigin(page.url())) throw new AuthenticationStopped("unknown");
  const restricted = await page.evaluate(() =>
    /attention required.*cloudflare|just a moment|access denied|captcha/i.test(document.title) ||
    /checking your browser|verify you are human|are you human|verifique que você é humano/i.test(document.body?.innerText ?? "") ||
    !!document.querySelector('iframe[src*="captcha"], iframe[src*="challenges.cloudflare.com"]'));
  if (restricted) throw new AuthenticationStopped("manual_verification");
}
