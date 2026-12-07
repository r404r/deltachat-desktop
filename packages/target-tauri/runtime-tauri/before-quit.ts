/**
 * Run the shared `onBeforeQuit` hook, then tell the host it may exit.
 * A thrown hook or a failed ack is logged. The host still has its own timeout.
 */
export async function finishBeforeQuit(
  onBeforeQuit: (() => Promise<void> | void) | undefined,
  signalDone: () => Promise<void> | void,
  logError: (error: unknown) => void
): Promise<void> {
  try {
    await onBeforeQuit?.()
  } catch (error) {
    logError(error)
  }
  try {
    await signalDone()
  } catch (error) {
    logError(error)
  }
}

/** Collapse overlapping quit notifications into one in-flight run. */
export function singleFlight(run: () => Promise<void>): () => Promise<void> {
  let current: Promise<void> | null = null
  return () => {
    if (current) {
      return current
    }
    const pending = run().finally(() => {
      if (current === pending) {
        current = null
      }
    })
    current = pending
    return pending
  }
}
