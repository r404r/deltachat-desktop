import { C } from '@deltachat/jsonrpc-client'
import { BackendRemote } from '../backend-com'
import { unknownErrorToString } from '@deltachat-desktop/shared/unknownErrorToString'
import { getLogger } from '@deltachat-desktop/shared/logger'
import { parseFingerprintFromInfo } from '../utils/parseEncryptionInfo'

const log = getLogger('renderer/backend/key-management')

// -- Type definitions for key management --
// These types define the contract for future core RPC APIs.
// Phase 1 uses existing APIs; Phase 3 will switch to dedicated endpoints.

/** Key source indicating how the key was obtained */
export type KeySource = 'autocrypt' | 'gossip' | 'securejoin' | 'manual_import'

/** Trust level of a key */
export type KeyTrustLevel =
  | 'verified'
  | 'trusted'
  | 'pinned'
  | 'opportunistic'
  | 'unknown'

/** Information about the account's own key */
export interface AccountKeyInfo {
  fingerprint: string
  address: string
  encryptionInfo: string
}

/** Key info for a contact */
export interface ContactKeyInfo {
  contactId: number
  displayName: string
  address: string
  fingerprint: string
  isEncrypted: boolean
  encryptionInfo: string
}

/** Result of a pin/unpin operation */
export interface KeyOperationResult {
  success: boolean
  error?: string
}

// -- RPC adapter functions --
// These wrap existing or future core APIs.

/**
 * Get account key info.
 *
 * Core refuses `getContactEncryptionInfo` for the self contact ("special
 * contact"). We obtain the fingerprint via a two-step flow:
 *
 * 1. Get the account's own Setup-Contact QR string using
 *    `getChatSecurejoinQrCode(accountId, null)`.
 * 2. Pass that string to `checkQr()` — core parses it and returns a structured
 *    `Qr` union whose `withdrawVerifyContact` / `reviveVerifyContact` variants
 *    (what core returns when you "scan" your own QR) carry a `fingerprint`
 *    field. Using core's parser instead of a regex avoids format drift.
 *
 * If `checkQr` does not yield a fingerprint (e.g. unexpected QR kind), fall
 * back to a regex parse of the QR URI as a best-effort.
 *
 * The address is the self contact's address. Core 2.69 removed the
 * `configured_addr` config key (c1d367cad); `getConfig` now throws
 * `unknown key "configured_addr"`.
 */
export async function getAccountKeyInfo(
  accountId: number
): Promise<AccountKeyInfo> {
  const [qr, address] = await Promise.all([
    BackendRemote.rpc.getChatSecurejoinQrCode(accountId, null),
    readSelfAddress(accountId),
  ])

  let fingerprint = ''
  try {
    const parsed = await BackendRemote.rpc.checkQr(accountId, qr)
    if (parsed && typeof parsed === 'object' && 'fingerprint' in parsed) {
      const fp = (parsed as { fingerprint?: unknown }).fingerprint
      if (typeof fp === 'string') {
        fingerprint = fp
      }
    }
    if (!fingerprint) {
      log.warn(
        'checkQr returned no fingerprint for account self QR',
        'kind=',
        (parsed as { kind?: unknown })?.kind,
        'qr_prefix=',
        redactQrForLog(qr)
      )
    }
  } catch (err) {
    log.warn(
      'checkQr failed on account self QR',
      err,
      'qr_prefix=',
      redactQrForLog(qr)
    )
  }

  if (!fingerprint) {
    // Best-effort regex fallback against `OPENPGP4FPR:<hex>#...`.
    fingerprint = parseFingerprintFromQr(qr)
  }

  return {
    fingerprint: formatFingerprint(fingerprint),
    address: address ?? '',
    encryptionInfo: qr,
  }
}

/** Get key info for a contact */
export async function getContactKeyInfo(
  accountId: number,
  contactId: number
): Promise<ContactKeyInfo> {
  const [contact, encryptionInfo, selfFingerprint] = await Promise.all([
    BackendRemote.rpc.getContact(accountId, contactId),
    BackendRemote.rpc.getContactEncryptionInfo(accountId, contactId),
    // v2.69.0 encryption info no longer labels blocks with the address.
    // Our own fingerprint (same path as the account-key screen) tells the
    // parser which block belongs to the contact. A failure here must not
    // hide the contact: v2.62.0 text can still be parsed from the address.
    getAccountKeyInfo(accountId)
      .then(info => info.fingerprint)
      .catch(err => {
        log.warn('getAccountKeyInfo failed while reading a contact key', err)
        return ''
      }),
  ])
  return {
    contactId,
    displayName: contact.displayName,
    address: contact.address,
    fingerprint: parseFingerprintFromInfo(
      encryptionInfo,
      contact.address,
      selfFingerprint,
      contact.displayName
    ),
    isEncrypted: contact.e2eeAvail,
    encryptionInfo,
  }
}

/** Pin a specific key for a contact (stub until core supports it) */
export async function pinContactKey(
  _accountId: number,
  _contactId: number,
  _fingerprint: string
): Promise<KeyOperationResult> {
  // TODO: Phase 3 — call RPC pin_contact_key when available in core
  return { success: false, error: 'Not yet supported by core' }
}

/** Unpin key for a contact (stub until core supports it) */
export async function unpinContactKey(
  _accountId: number,
  _contactId: number
): Promise<KeyOperationResult> {
  // TODO: Phase 3 — call RPC unpin_contact_key when available in core
  return { success: false, error: 'Not yet supported by core' }
}

/**
 * Import a secret key from an ASCII-armored PGP file.
 *
 * Wraps core's `import_self_keys` RPC. Constraints (must surface in UI):
 * - Only `.asc` (ASCII-armored) format is supported
 * - The key must not be passphrase-protected (core accepts `null` only today)
 * - Only RSA or Ed25519 keys work reliably
 * - Importing replaces the current account key
 * - Verified/SecureJoin groups will show "non-verified encryption" warnings
 *   after the swap
 *
 * Upstream removed the UI for this on 2025-03-18 (PR #4784) as a product
 * decision. The RPC itself is still present and functional in core v2.49.0.
 */
export async function importSelfSecretKey(
  accountId: number,
  path: string
): Promise<KeyOperationResult> {
  try {
    await BackendRemote.rpc.importSelfKeys(accountId, path, null)
    return { success: true }
  } catch (err) {
    return { success: false, error: unknownErrorToString(err) }
  }
}

/**
 * Export the account's key pair (private + public) to ASCII-armored PGP
 * files inside `directoryPath`.
 *
 * Wraps core's `export_self_keys` RPC. Constraints (must surface in UI):
 * - `directoryPath` must be a DIRECTORY; core writes multiple `.asc` files
 *   into it (private and public halves).
 * - Exported keys are UNENCRYPTED — `passphrase` is always `null` because
 *   the legacy UI never wired it up. Anyone with file-system access can
 *   read the private key.
 * - There is no revocation: leaked keys can decrypt past and future
 *   messages sent to this account.
 * - In browser mode, pass `<BROWSER>` as `directoryPath`; the runtime
 *   rewrites it to a server-side temp directory and the caller shows the
 *   user a `/download-backup/<file>` link for each written file.
 *
 * Upstream removed the UI on 2025-12-05 (PR #5801) as "dead code" after
 * the import UI was removed. The RPC is still present and functional.
 */
export async function exportSelfSecretKey(
  accountId: number,
  directoryPath: string
): Promise<KeyOperationResult> {
  try {
    await BackendRemote.rpc.exportSelfKeys(accountId, directoryPath, null)
    return { success: true }
  } catch (err) {
    return { success: false, error: unknownErrorToString(err) }
  }
}

// -- Helpers --

/**
 * Account address for the key screen.
 *
 * `getContact` on the self id can fail before the account is configured.
 * Return `''` so the fingerprint from the setup QR still renders.
 */
async function readSelfAddress(accountId: number): Promise<string> {
  try {
    const selfContact = await BackendRemote.rpc.getContact(
      accountId,
      C.DC_CONTACT_ID_SELF
    )
    return selfContact.address ?? ''
  } catch (err) {
    log.warn('getContact(DC_CONTACT_ID_SELF) failed', err)
    return ''
  }
}

/**
 * Parse fingerprint from an OPENPGP4FPR QR URI.
 * Format: `OPENPGP4FPR:<HEX_FINGERPRINT>#a=<email>&...`
 */
function parseFingerprintFromQr(qr: string): string {
  const match = qr.match(/^OPENPGP4FPR:([A-Fa-f0-9]+)/i)
  return match ? match[1].toUpperCase() : ''
}

/**
 * Format a continuous hex fingerprint into groups of 4 chars separated by spaces,
 * e.g. "ABCD12345678..." → "ABCD 1234 5678 ..."
 */
function formatFingerprint(hex: string): string {
  if (!hex) return ''
  return hex.match(/.{1,4}/g)?.join(' ') ?? hex
}

/**
 * Redact a SecureJoin / account QR for safe logging. The QR URI contains
 * invitation material (invitenumber, authcode) and the account address, so
 * only the scheme prefix (before the first ':') is kept.
 */
function redactQrForLog(qr: string): string {
  if (!qr) return '<empty>'
  const schemeEnd = qr.indexOf(':')
  return schemeEnd >= 0 ? qr.slice(0, schemeEnd + 1) + '…' : '<unknown-scheme>'
}
