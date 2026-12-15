export function isMissingRpc(error: unknown, functionName: string): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown; details?: unknown };
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const message = typeof candidate.message === "string" ? candidate.message : "";
  const details = typeof candidate.details === "string" ? candidate.details : "";
  const haystack = `${message} ${details}`;

  return (
    code === "PGRST202" ||
    (haystack.includes(functionName) &&
      /could not find|not found|schema cache/i.test(haystack))
  );
}

export function rpcMessage(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const candidate = error as { message?: unknown };
  return typeof candidate.message === "string" ? candidate.message : "";
}
