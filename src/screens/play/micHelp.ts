/** Pure helpers for mic errors (kept apart from micBridge so tests don't load `src/mic`). */

export type MicErrorCode = 'denied' | 'no-device' | 'insecure' | 'unsupported' | 'failed';

const MIC_CODES: readonly MicErrorCode[] = ['denied', 'no-device', 'insecure', 'unsupported', 'failed'];

/** Map anything thrown by `startMic` (MicError, DOMException…) to a MicError code. */
export function micErrorCode(err: unknown): MicErrorCode {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && (MIC_CODES as readonly string[]).includes(code)) return code as MicErrorCode;
  const name = (err as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'no-device';
  return 'failed';
}

/** Help text for a MicError code. */
export function micErrorHelp(code: MicErrorCode): { title: string; body: string; steps: string[] } {
  switch (code) {
    case 'denied':
      return {
        title: 'Microphone blocked',
        body: 'The browser was told not to let Guitar Zero use the mic. Turn it back on, then try again:',
        steps: [
          'Chrome / Edge: click the icon left of the address bar → Site settings → Microphone → Allow.',
          'Firefox: click the mic icon in the address bar → remove "Blocked", then reload.',
          'Safari (Mac): Safari → Settings for this website → Microphone → Allow.',
          'iPad / iPhone: Settings app → Safari → Microphone → Ask or Allow, then reload the page.',
        ],
      };
    case 'insecure':
      return {
        title: 'Needs a secure page',
        body: 'Browsers only allow the mic on https:// pages (or localhost). Open Guitar Zero from its https address.',
        steps: [],
      };
    case 'no-device':
      return {
        title: 'No microphone found',
        body: 'Plug in a mic or audio interface (or allow the built-in one), then try again.',
        steps: ['Check the system sound settings list an input device.', 'If you picked a device in Settings → Input, choose "Default".'],
      };
    case 'unsupported':
      return {
        title: "This browser can't listen",
        body: 'Mic scoring needs getUserMedia and AudioWorklet. Try a current Chrome, Edge, Firefox or Safari, or play in tap mode.',
        steps: [],
      };
    default:
      return {
        title: "Couldn't start the mic",
        body: 'Another app may be using it, or the device stopped responding.',
        steps: ['Close other apps that use the mic (calls, recorders).', 'Unplug and re-plug the device, then try again.'],
      };
  }
}
