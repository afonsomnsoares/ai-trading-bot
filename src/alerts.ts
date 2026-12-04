/**
 * Discord-compatible webhook. A failed alert is logged by the caller and never stops the desk.
 * The URL comes from ALERT_WEBHOOK_URL and is not written into the journal.
 */
export async function sendAlert(webhookUrl: string | undefined, text: string): Promise<void> {
  if (!webhookUrl) return;
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: text.slice(0, 1800), text: text.slice(0, 1800) }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`alert webhook HTTP ${response.status}`);
}
