/**
 * Logs the real error on the server and returns a safe message for the client.
 * A database error message holds the SQL text and its values. Never send it out.
 */
export function publicError(message: string, error: unknown): string {
  console.error(`${message}:`, error)
  return message
}
