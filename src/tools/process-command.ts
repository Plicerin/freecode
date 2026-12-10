/** Defense in depth for recognizable stop commands, not a parser/sandbox for arbitrary code. */
export function processCommandViolation(command: string): string | undefined {
  if (/(?:\b(?:taskkill(?:\.exe)?|stop-process|spps|kill-process|pkill|killall|kill|tskill|pskill|stop-service|restart-service|stop-computer|restart-computer|shutdown(?:\.exe)?|TerminateProcess)\b|\.\s*(?:Kill|Terminate|CloseMainWindow)\s*\(|\bInvoke-(?:Cim|Wmi)Method\b[^\n]*\bTerminate\b)/i.test(command)) {
    return "Process termination through Shell is blocked. Use ProcessStop with an exact PID; it verifies process identity and requires a fresh, one-time approval. A question about stopping or an earlier Shell grant is not permission to terminate an application.";
  }
  return undefined;
}
