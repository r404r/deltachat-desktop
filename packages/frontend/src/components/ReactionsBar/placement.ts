type Size = { width: number; height: number }

const VIEWPORT_MARGIN = 4

export function getReactionsBarPlacement(
  { x, y }: { x: number; y: number },
  content: Size,
  viewport: Size
) {
  const maxWidth = Math.max(0, viewport.width - 2 * VIEWPORT_MARGIN)
  const maxHeight = Math.max(0, viewport.height - 2 * VIEWPORT_MARGIN)
  const width = Math.min(content.width, maxWidth)
  const height = Math.min(content.height, maxHeight)

  const above = y - VIEWPORT_MARGIN
  const below = viewport.height - VIEWPORT_MARGIN - y
  // Prefer above, then below if it fits. If neither fits, use the
  // roomier side and shift just enough to keep the menu on-screen.
  const desiredTop = above >= height || above >= below ? y - height : y
  const right = VIEWPORT_MARGIN + maxWidth
  const bottom = VIEWPORT_MARGIN + maxHeight
  return {
    left: Math.max(VIEWPORT_MARGIN, Math.min(x - width / 2, right - width)),
    top: Math.max(VIEWPORT_MARGIN, Math.min(desiredTop, bottom - height)),
    maxWidth,
    maxHeight,
    scrollable: width < content.width || height < content.height,
  }
}
