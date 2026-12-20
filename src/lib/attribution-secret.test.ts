import { describe, it, expect } from 'vitest'
import { attributionSecrets, secretMatches } from './attribution-secret'

describe('attribution secrets (one per destination)', () => {
  it('collects ATTRIBUTION_SECRET and ATTRIBUTION_SECRET_<PRODUCT>, ignoring empties and look-alikes', () => {
    const s = attributionSecrets({
      ATTRIBUTION_SECRET: 'rs-secret',
      ATTRIBUTION_SECRET_WELDSHIFT: 'ws-secret',
      ATTRIBUTION_SECRET_SHAPESHIFT: ' ss-secret ',
      ATTRIBUTION_SECRET_EMPTY: '',
      NOT_ATTRIBUTION_SECRET: 'nope',
      ATTRIBUTION_SECRETX: 'nope',
    })
    expect(s.sort()).toEqual(['rs-secret', 'ss-secret', 'ws-secret'])
  })

  it('accepts any configured secret and nothing else', () => {
    const s = ['rs-secret', 'ws-secret']
    expect(secretMatches('rs-secret', s)).toBe(true)
    expect(secretMatches('ws-secret', s)).toBe(true)
    expect(secretMatches('ws-secreT', s)).toBe(false)
    expect(secretMatches('', s)).toBe(false)
    expect(secretMatches(null, s)).toBe(false)
    expect(secretMatches('rs-secret', [])).toBe(false)
  })
})
