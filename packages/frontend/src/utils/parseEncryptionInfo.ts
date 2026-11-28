// core's `Fingerprint::human_readable()`: groups of 4 hex chars, 5 groups per line
const FINGERPRINT_LINE = /^[A-Fa-f0-9]{4}(\s+[A-Fa-f0-9]{4}){4,}$/

type FingerprintBlock = {
  /** Header text without the trailing colon. */
  header: string
  fingerprint: string
}

/**
 * Parse a contact's fingerprint from the encryption info text returned by
 * core's `getContactEncryptionInfo`.
 *
 * v2.62.0 headers are `<name> (<addr>):` and core orders the two blocks by
 * address. v2.69.0 headers are `<name>:` only (`cat_fingerprint` dropped the
 * address), core orders by `fingerprint_self < fingerprint_other`, and the
 * text may end with a `Relays:` section. The self block is labeled with the
 * translated "Me" stock string, not the account address.
 *
 * Pass `selfFingerprint` (any spacing) so the v2.69.0 contact block can be
 * told apart from our own. When every block is that fingerprint, or there is
 * only one block and it matches, the contact is us and that fingerprint is
 * returned. `displayName` breaks a tie if more than one block is not ours.
 *
 * Returns an empty string when no contact fingerprint can be identified.
 */
export function parseFingerprintFromInfo(
  info: string,
  address: string,
  selfFingerprint?: string,
  displayName?: string
): string {
  const blocks = parseFingerprintBlocks(info)
  if (blocks.length === 0) return ''

  const byAddress = blocks.find(block =>
    headerHasAddress(block.header, address)
  )
  if (byAddress) return byAddress.fingerprint

  const selfNorm = normalizeFingerprint(selfFingerprint)
  if (selfNorm) {
    const others = blocks.filter(
      block => normalizeFingerprint(block.fingerprint) !== selfNorm
    )
    if (others.length === 1) {
      const only = others[0]
      if (only) return only.fingerprint
    }
    if (others.length > 1) {
      return blockMatchingName(others, displayName)?.fingerprint ?? ''
    }
    // Every block is our own key: self-chat, or a single self block.
    const own = blocks[0]
    if (own) return own.fingerprint
  }

  return blockMatchingName(blocks, displayName)?.fingerprint ?? ''
}

function parseFingerprintBlocks(info: string): FingerprintBlock[] {
  const lines = info.split('\n').map(line => line.trim())
  const blocks: FingerprintBlock[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line == null || !line.endsWith(':') || FINGERPRINT_LINE.test(line)) {
      continue
    }

    const fingerprintLines: string[] = []
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]
      if (next == null || !FINGERPRINT_LINE.test(next)) break
      fingerprintLines.push(next)
    }
    if (fingerprintLines.length === 0) continue

    blocks.push({
      header: line.slice(0, -1).trim(),
      fingerprint: fingerprintLines.join(' '),
    })
  }

  return blocks
}

function headerHasAddress(header: string, address: string): boolean {
  if (!address) return false
  return header.toLowerCase().endsWith(`(${address.toLowerCase()})`)
}

function normalizeFingerprint(fingerprint: string | undefined): string {
  if (!fingerprint) return ''
  return fingerprint.replace(/\s+/g, '').toUpperCase()
}

/**
 * Group a fingerprint into chunks of 4 hex characters.
 *
 * `checkQr` already returns a spaced fingerprint, sometimes split across
 * lines. Whitespace counts toward `/.{1,4}/` unless it is removed first.
 */
export function formatFingerprint(hex: string): string {
  const clean = hex.replace(/\s+/g, '').toUpperCase()
  if (!clean) return ''
  return clean.match(/.{1,4}/g)?.join(' ') ?? clean
}

function blockMatchingName(
  blocks: FingerprintBlock[],
  displayName: string | undefined
): FingerprintBlock | undefined {
  const name = displayName?.trim().toLowerCase()
  if (!name) return undefined
  return blocks.find(block => block.header.toLowerCase() === name)
}
