import assert from 'node:assert/strict'
import { test } from 'node:test'

import { finishBeforeQuit, singleFlight } from './before-quit.ts'

test('complete hook signals done after the hook resolves', async () => {
  const order: string[] = []
  await finishBeforeQuit(
    async () => {
      order.push('hook')
    },
    async () => {
      order.push('done')
    },
    () => {
      order.push('error')
    }
  )
  assert.deepEqual(order, ['hook', 'done'])
})

test('a missing hook still signals done', async () => {
  let done = false
  await finishBeforeQuit(
    undefined,
    async () => {
      done = true
    },
    () => {
      throw new Error('unexpected')
    }
  )
  assert.equal(done, true)
})

test('a thrown hook is logged and done is still signaled', async () => {
  const errors: unknown[] = []
  let done = false
  await finishBeforeQuit(
    async () => {
      throw new Error('draft failed')
    },
    async () => {
      done = true
    },
    error => {
      errors.push(error)
    }
  )
  assert.equal(done, true)
  assert.equal(errors.length, 1)
  assert.match(String(errors[0]), /draft failed/)
})

test('a failed ack is logged and does not reject the quit handler', async () => {
  const errors: unknown[] = []
  await finishBeforeQuit(
    async () => {},
    async () => {
      throw new Error('ack failed')
    },
    error => {
      errors.push(error)
    }
  )
  assert.equal(errors.length, 1)
})

test('duplicate quit notifications share one in-flight run', async () => {
  let runs = 0
  let release: () => void = () => {}
  const gate = singleFlight(
    () =>
      new Promise(resolve => {
        runs += 1
        release = resolve
      })
  )
  const first = gate()
  const second = gate()
  assert.equal(first, second)
  assert.equal(runs, 1)
  release()
  await first
  const third = gate()
  assert.equal(runs, 2)
  release()
  await third
})
