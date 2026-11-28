import { expect } from 'chai'
import { describe, it } from 'mocha'

import { parseFingerprintFromInfo } from '../utils/parseEncryptionInfo.js'

const SELF_FP = 'AAAA 1111 AAAA 1111 AAAA\n1111 AAAA 1111 AAAA 1111'
const OTHER_FP = 'BBBB 2222 BBBB 2222 BBBB\n2222 BBBB 2222 BBBB 2222'
const OTHER_FP_FLAT = OTHER_FP.replace('\n', ' ')

// mirrors core's `Contact::get_encrinfo` output format
function encrInfo(
  blocks: { name: string; addr: string; fingerprint: string }[]
): string {
  let ret = 'Messages are end-to-end encrypted.\nFingerprints:'
  for (const { name, addr, fingerprint } of blocks) {
    ret += `\n\n${name} (${addr}):\n${fingerprint}`
  }
  return ret + '\n\nRelays:\nrelay.example.org'
}

const self = { name: 'Me', addr: 'me@example.org', fingerprint: SELF_FP }
const other = {
  name: 'Bob',
  addr: 'bob@example.org',
  fingerprint: OTHER_FP,
}

describe('parseFingerprintFromInfo', () => {
  it("returns the contact's fingerprint when it is listed second", () => {
    // core lists self first if the self address sorts first
    const info = encrInfo([self, other])
    expect(parseFingerprintFromInfo(info, other.addr)).to.eq(OTHER_FP_FLAT)
  })

  it("returns the contact's fingerprint when it is listed first", () => {
    const info = encrInfo([other, self])
    expect(parseFingerprintFromInfo(info, other.addr)).to.eq(OTHER_FP_FLAT)
  })

  it('matches the address case-insensitively', () => {
    const info = encrInfo([self, other])
    expect(parseFingerprintFromInfo(info, 'Bob@Example.org')).to.eq(
      OTHER_FP_FLAT
    )
  })

  it('returns empty string if there is no fingerprint for the address', () => {
    expect(parseFingerprintFromInfo('No encryption.', other.addr)).to.eq('')
    expect(parseFingerprintFromInfo('', other.addr)).to.eq('')
    expect(parseFingerprintFromInfo(encrInfo([self]), other.addr)).to.eq('')
  })

  // core v2.69.0: `cat_fingerprint` prints `<name>:` and sorts by fingerprint
  function encrInfoV269(
    blocks: { name: string; fingerprint: string }[]
  ): string {
    let ret = 'Messages are end-to-end encrypted.\nFingerprints:'
    for (const { name, fingerprint } of blocks) {
      ret += `\n\n${name}:\n${fingerprint}`
    }
    return ret + '\n\nRelays:\nrelay.example.org'
  }

  const selfFlat = SELF_FP.replace('\n', ' ')

  it('reads the v2.69.0 contact fingerprint when it is listed second', () => {
    const info = encrInfoV269([
      { name: 'Me', fingerprint: SELF_FP },
      { name: 'Bob', fingerprint: OTHER_FP },
    ])
    expect(
      parseFingerprintFromInfo(info, other.addr, selfFlat, other.name)
    ).to.eq(OTHER_FP_FLAT)
    expect(parseFingerprintFromInfo(info, other.addr, selfFlat)).not.to.match(
      /relay/i
    )
  })

  it('reads the v2.69.0 contact fingerprint when it is listed first', () => {
    const info = encrInfoV269([
      { name: 'Bob', fingerprint: OTHER_FP },
      { name: 'Me', fingerprint: SELF_FP },
    ])
    // checkQr fingerprint is continuous hex; the info text is grouped.
    const selfHex = selfFlat.replace(/\s/g, '')
    expect(
      parseFingerprintFromInfo(info, other.addr, selfHex, other.name)
    ).to.eq(OTHER_FP_FLAT)
  })

  it('returns our fingerprint when the contact is ourselves', () => {
    const duplicated = encrInfoV269([
      { name: 'Me', fingerprint: SELF_FP },
      { name: 'Me', fingerprint: SELF_FP },
    ])
    expect(
      parseFingerprintFromInfo(duplicated, self.addr, selfFlat, 'Me')
    ).to.eq(selfFlat)

    const onlySelf = encrInfoV269([{ name: 'Me', fingerprint: SELF_FP }])
    expect(parseFingerprintFromInfo(onlySelf, self.addr, selfFlat, 'Me')).to.eq(
      selfFlat
    )
  })

  it('still reads the v2.62.0 address header when a self fingerprint is passed', () => {
    const info = encrInfo([self, other])
    expect(
      parseFingerprintFromInfo(info, other.addr, selfFlat, other.name)
    ).to.eq(OTHER_FP_FLAT)
  })

  it('falls back to the display name on v2.69.0 text without a self fingerprint', () => {
    const info = encrInfoV269([
      { name: 'Me', fingerprint: SELF_FP },
      { name: 'Bob', fingerprint: OTHER_FP },
    ])
    expect(parseFingerprintFromInfo(info, other.addr, undefined, 'Bob')).to.eq(
      OTHER_FP_FLAT
    )
  })
})
