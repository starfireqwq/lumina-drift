/**
 * The web app at its own fixed address. Only that build knows the address (see vite.config.ts), and the page has to
 * be open there: a page sent by a painter's own computer (tunnel, LAN) uses that person's traffic and changes its
 * address, so what a browser keeps for it would be lost.
 */
export function isFixedWebApp(
  href: string | undefined = typeof window === 'undefined' ? undefined : window.location?.href,
  home: string = typeof __WEB_APP_URL__ === 'string' ? __WEB_APP_URL__ : '',
): boolean {
  if (!home || !href) return false;
  try {
    const here = new URL(href), at = new URL(home);
    return /^https?:$/.test(here.protocol) && here.origin === at.origin && here.pathname.startsWith(at.pathname);
  } catch {
    return false;
  }
}

/** Opened from the home screen or as an installed app */
export const isStandalone = () => typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

export function isAppleTouchDevice(nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> = navigator): boolean {
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}

/**
 * What a file button accepts. iPhones and iPads can grey out files whose extension they do not know
 * (.lumina, .clip, .kra ...), so there every file can be picked and the reader says when it cannot use one.
 */
export function pickable(accept: string, apple = isAppleTouchDevice()): string | undefined {
  return apple ? undefined : accept;
}
