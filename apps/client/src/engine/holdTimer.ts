/** How late a timer may run before the screen counts as having been stuck */
const LATE_MS = 50;
/** Time for the movements that piled up meanwhile to arrive */
const SETTLE_MS = 80;

/**
 * A timer for "held still this long". When the screen was stuck, a plain timer runs before the
 * movements waiting in line, and a finger that kept moving looks held still. A late timer therefore
 * looks again a moment later, by which time a movement has had its chance to clear it.
 * `keep` is given each timer in turn, for clearing it.
 */
export function startHoldTimer(ms: number, fire: () => void, keep: (timer: ReturnType<typeof setTimeout>) => void): void {
  let due = performance.now() + ms;
  let again = 3;
  const check = () => {
    const now = performance.now();
    if (now - due > LATE_MS && again-- > 0) {
      due = now + SETTLE_MS;
      keep(setTimeout(check, SETTLE_MS));
    } else fire();
  };
  keep(setTimeout(check, ms));
}
