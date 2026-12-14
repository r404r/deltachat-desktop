import { expect } from 'chai'
import { describe, it } from 'mocha'

import { getReactionsBarPlacement } from '../components/ReactionsBar/placement.js'

describe('reaction popover placement', () => {
  const row = { width: 260, height: 48 }
  const viewport = { width: 320, height: 480 }

  it('centers above the trigger when there is room', () => {
    const position = getReactionsBarPlacement({ x: 160, y: 200 }, row, viewport)
    expect(position).to.include({ left: 30, top: 152, scrollable: false })
  })

  it('flips at the top and shifts in from either horizontal edge', () => {
    const left = getReactionsBarPlacement({ x: 2, y: 12 }, row, viewport)
    const right = getReactionsBarPlacement({ x: 318, y: 478 }, row, viewport)
    expect(left).to.include({ left: 4, top: 12 })
    expect(right).to.include({ left: 56, top: 428 })
  })

  it('keeps a larger picker inside the viewport and leaves it scrollable', () => {
    const picker = { width: 352, height: 410 }
    const narrow = { width: 240, height: 320 }
    const position = getReactionsBarPlacement({ x: 238, y: 12 }, picker, narrow)
    expect(position).to.deep.equal({
      left: 4,
      top: 4,
      maxWidth: 232,
      maxHeight: 312,
      scrollable: true,
    })
  })

  it('repositions a taller picker even when neither side fits', () => {
    const picker = { width: 290, height: 360 }
    const position = getReactionsBarPlacement(
      { x: 160, y: 170 },
      picker,
      viewport
    )
    expect(position).to.include({ left: 15, top: 116, scrollable: false })
  })
})
