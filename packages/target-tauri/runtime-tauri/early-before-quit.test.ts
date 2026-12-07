/**
 * Bundle the real Tauri runtime and deliver `beforeQuit` through the
 * production Channel callback (`{index, message}`) before `initialize` finishes.
 * The default Channel handler does not replay messages that arrived earlier.
 */
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { test, before, after } from 'node:test'
import { pathToFileURL } from 'node:url'

import esbuild from 'esbuild'

const fixtureDir = '/data/work/deltachat-quit-early-fixture-2026-12-07'
const outfile = path.join(fixtureDir, 'runtime.mjs')
const packageRoot = path.resolve(import.meta.dirname, '..')

const rejections: unknown[] = []
function onRejection(reason: unknown) {
  rejections.push(reason)
}

type MainEvent = { event: string; data?: unknown }

before(async () => {
  process.on('unhandledRejection', onRejection)
  await rm(fixtureDir, { recursive: true, force: true })
  await esbuild.build({
    absWorkingDir: packageRoot,
    entryPoints: ['runtime-tauri/runtime.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    keepNames: true,
    outfile,
    banner: {
      js: 'const window = globalThis.window\nconst navigator = globalThis.navigator\n',
    },
    logLevel: 'silent',
  })
})

after(async () => {
  process.off('unhandledRejection', onRejection)
  await rm(fixtureDir, { recursive: true, force: true })
})

let loadCount = 0

function createHarness(options?: { deliverOnRegister?: boolean }) {
  const callbacks = new Map<number, (payload: unknown) => void>()
  let nextCallbackId = 0
  let nextEventIndex = 0
  const commands: string[] = []
  const order: string[] = []
  let acks = 0
  let eventsCallback: ((payload: unknown) => void) | undefined
  let channelJson = ''
  let releaseConfig: (value: unknown) => void = () => {}
  const configGate = new Promise(resolve => {
    releaseConfig = resolve
  })
  let holdConfig = true

  const window = {
    localeData: { locale: 'en' },
    matchMedia() {
      return {
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }
    },
    __TAURI_INTERNALS__: {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { label: 'main' },
      },
      transformCallback(callback: (payload: unknown) => void) {
        const id = nextCallbackId
        nextCallbackId += 1
        callbacks.set(id, callback)
        return id
      },
      unregisterCallback(id: number) {
        callbacks.delete(id)
      },
      convertFileSrc(filePath: string) {
        return filePath
      },
      invoke(cmd: string, args?: { events?: { id: number; toJSON?: () => string } }) {
        commands.push(cmd)
        if (cmd === 'set_main_window_channels' && args?.events) {
          channelJson = String(args.events.toJSON?.())
          eventsCallback = callbacks.get(args.events.id)
          if (options?.deliverOnRegister) {
            eventsCallback?.({ index: 0, message: { event: 'beforeQuit' } })
            nextEventIndex = 1
          }
          return Promise.resolve(null)
        }
        if (cmd === 'before_quit_done') {
          acks += 1
          order.push('done')
          return Promise.resolve(null)
        }
        if (cmd === 'get_frontend_run_config') {
          if (holdConfig) {
            return configGate
          }
          return Promise.resolve(frontendConfig)
        }
        if (cmd === 'get_runtime_info') {
          return Promise.resolve({})
        }
        if (cmd === 'get_current_logfile') {
          return Promise.resolve('/tmp/deltachat.log')
        }
        if (cmd === 'plugin:store|get_store') {
          return Promise.resolve(1)
        }
        if (cmd === 'plugin:event|listen') {
          return Promise.resolve(1)
        }
        return Promise.resolve(null)
      },
    },
    r: undefined as RuntimeHandle | undefined,
  }

  return {
    window,
    commands,
    order,
    channelJson: () => channelJson,
    ackCount: () => acks,
    deliver(message: MainEvent) {
      const callback = eventsCallback
      if (!callback) {
        throw new Error('events channel was not registered')
      }
      const index = nextEventIndex
      nextEventIndex += 1
      callback({ index, message })
    },
    releaseInitialize() {
      holdConfig = false
      releaseConfig(frontendConfig)
    },
  }
}

const frontendConfig = {
  log_debug: false,
  log_to_console: false,
  devtools: false,
  dev_mode: false,
  forced_tray_icon: false,
  theme: null,
  theme_watch: false,
}

type RuntimeHandle = {
  initialize: (
    setLogHandler: () => void,
    getLogger: () => {
      error: (...args: unknown[]) => void
      debug: (...args: unknown[]) => void
      info: (...args: unknown[]) => void
    }
  ) => Promise<void>
  onBeforeQuit?: () => Promise<void>
  onShowDialog?: (kind: string) => void
}

async function loadRuntime(options?: { deliverOnRegister?: boolean }) {
  const harness = createHarness(options)
  globalThis.window = harness.window as unknown as Window & typeof globalThis.window
  loadCount += 1
  await import(`${pathToFileURL(outfile).href}?n=${loadCount}`)
  const runtime = harness.window.r
  if (!runtime) {
    throw new Error('runtime did not assign window.r')
  }
  return { harness, runtime }
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}

function logger() {
  return {
    error() {},
    debug() {},
    info() {},
  }
}

test('registration-time beforeQuit acks once before initialize starts', async () => {
  rejections.length = 0
  const { harness } = await loadRuntime({ deliverOnRegister: true })
  await flush()
  console.log(
    JSON.stringify({
      case: 'register',
      channel: harness.channelJson(),
      commands: harness.commands,
      acks: harness.ackCount(),
    })
  )
  assert.match(harness.channelJson(), /^__CHANNEL__:\d+$/)
  assert.equal(harness.commands[0], 'set_main_window_channels')
  assert.equal(harness.commands.includes('get_frontend_run_config'), false)
  assert.equal(harness.ackCount(), 1)
  assert.deepEqual(harness.order, ['done'])
  assert.equal(rejections.length, 0)
})

test('beforeQuit during initialize acks once and is not replayed', async () => {
  rejections.length = 0
  const { harness, runtime } = await loadRuntime()
  let dialog: string | undefined
  runtime.onShowDialog = kind => {
    dialog = kind
  }
  const pending = runtime.initialize(() => {}, logger)
  await flush()
  assert.equal(harness.commands.includes('get_frontend_run_config'), true)
  harness.deliver({ event: 'beforeQuit' })
  harness.deliver({ event: 'showAboutDialog' })
  await flush()
  assert.equal(dialog, undefined)
  assert.equal(harness.ackCount(), 1)
  harness.releaseInitialize()
  await pending
  await flush()
  assert.equal(harness.ackCount(), 1)
  runtime.onBeforeQuit = async () => {
    harness.order.push('hook')
  }
  harness.deliver({ event: 'beforeQuit' })
  await flush()
  harness.deliver({ event: 'showAboutDialog' })
  console.log(
    JSON.stringify({
      case: 'during-initialize',
      commands: harness.commands,
      order: harness.order,
      acks: harness.ackCount(),
      dialog,
    })
  )
  assert.equal(harness.ackCount(), 2)
  assert.deepEqual(
    harness.order.filter(item => item === 'hook' || item === 'done'),
    ['done', 'hook', 'done']
  )
  assert.equal(dialog, 'about')
  assert.equal(rejections.length, 0)
})

test('a throwing hook before the logger exists still acks once', async () => {
  rejections.length = 0
  const { harness, runtime } = await loadRuntime()
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args.map(item => String(item)).join(' '))
  }
  try {
    runtime.onBeforeQuit = async () => {
      throw new Error('draft failed')
    }
    harness.deliver({ event: 'beforeQuit' })
    await flush()
  } finally {
    console.error = original
  }
  console.log(
    JSON.stringify({
      case: 'logger-missing',
      acks: harness.ackCount(),
      logged,
      rejections: rejections.map(item => String(item)),
    })
  )
  assert.equal(harness.ackCount(), 1)
  assert.equal(rejections.length, 0)
  assert.equal(
    logged.some(line => line.includes('onBeforeQuit failed') && line.includes('draft failed')),
    true
  )
})
