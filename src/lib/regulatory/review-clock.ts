export const activeStageLimitMs = 20_000;

export function activeInterval(start: number, finish: number, lastInput: number, visible: boolean): number {
  return visible ? Math.max(0, Math.min(finish, lastInput + activeStageLimitMs) - start) : 0;
}
