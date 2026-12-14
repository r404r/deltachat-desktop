import { useEffect } from 'react'

import { runtime } from '@deltachat-desktop/runtime-interface'
import { getLogger } from '@deltachat-desktop/shared/logger'
import useDialog from '../../hooks/dialog/useDialog'

const log = getLogger('settings/language-reload')

/**
 * The locale the UI had before the first language change in the settings,
 * i.e. the language of strings that are cached outside of the i18n context.
 */
let localeOfCachedStrings: string | null = null
let reloadPending = false
let noDialogsOpen = false
let preparingReload = false

async function reloadIfIdle() {
  if (!reloadPending || !noDialogsOpen || preparingReload) {
    return
  }

  preparingReload = true
  try {
    // A WebView reload bypasses the native quit path that flushes drafts.
    await runtime.onBeforeQuit?.()

    // Settings may have reopened or returned to the original language.
    if (reloadPending && noDialogsOpen) {
      reloadPending = false
      runtime.reloadWebContent()
    }
  } catch (error) {
    log.error('failed to prepare language reload', error)
  } finally {
    preparingReload = false
  }
}

/**
 * Call after the language was changed in the settings. The window then gets
 * reloaded as soon as no dialog is open anymore, so that no cached strings in
 * the old language survive, unless the user went back to the original
 * language in the meantime.
 *
 * Waiting for all dialogs (not only the settings) to be closed matters
 * because some settings actions close the settings and open another dialog,
 * e.g. the log or the "add second device" dialog.
 */
export function languageChangedInSettings(
  previousLocale: string,
  newLocale: string
) {
  localeOfCachedStrings ??= previousLocale
  reloadPending = newLocale !== localeOfCachedStrings
  void reloadIfIdle()
}

/**
 * Must be used exactly once, inside of `DialogContextProvider`.
 */
export function useReloadAfterLanguageChange() {
  const { hasOpenDialogs } = useDialog()
  useEffect(() => {
    noDialogsOpen = !hasOpenDialogs
    void reloadIfIdle()
  }, [hasOpenDialogs])
}
