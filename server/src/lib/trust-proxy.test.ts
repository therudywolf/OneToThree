import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { hopCountTrust, isInternalPeerAddress, resolveTrustProxy } from './trust-proxy.js'

describe('isInternalPeerAddress', () => {
  it('accepts loopback and private ranges', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.18.0.5', '192.168.1.10', '::ffff:172.18.0.5', '::1', 'fd12:3456::1', 'fe80::1']) {
      expect(isInternalPeerAddress(a), a).toBe(true)
    }
  })

  it('rejects public, CGNAT, 6to4 and malformed addresses', () => {
    for (const a of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2002:a00::1', '2001:db8::1', 'fc0::1', 'not-an-ip', '']) {
      expect(isInternalPeerAddress(a), a).toBe(false)
    }
  })
})

describe('resolveTrustProxy', () => {
  it('keeps the documented TRUST_PROXY values', () => {
    expect(resolveTrustProxy('0', 'production')).toBe(false)
    expect(resolveTrustProxy('false', 'production')).toBe(false)
    expect(resolveTrustProxy(undefined, 'development')).toBe(false)
    expect(resolveTrustProxy(undefined, 'production')).toBeTypeOf('function')
    expect(resolveTrustProxy('true', undefined)).toBeTypeOf('function')
    expect(resolveTrustProxy(' 2 ', undefined)).toBeTypeOf('function')
  })
})

describe('hopCountTrust', () => {
  it('trusts the proxy hops only behind an internal peer', () => {
    const one = hopCountTrust(1)
    expect(one('172.18.0.2', 0)).toBe(true)
    expect(one('203.0.113.7', 1)).toBe(false)
    expect(one('203.0.113.7', 0)).toBe(false)
    const two = hopCountTrust(2)
    expect(two('172.18.0.2', 0)).toBe(true)
    expect(two('104.16.0.1', 1)).toBe(true)
    expect(two('203.0.113.7', 2)).toBe(false)
  })
})

describe('request.ip with Fastify', () => {
  async function ipFor(remoteAddress: string, xff?: string): Promise<string> {
    const app = Fastify({ trustProxy: hopCountTrust(1) })
    app.get('/ip', async (request) => ({ ip: request.ip }))
    const res = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress,
      headers: xff ? { 'x-forwarded-for': xff } : {},
    })
    await app.close()
    return (res.json() as { ip: string }).ip
  }

  it('uses the client address added by our proxy', async () => {
    expect(await ipFor('172.18.0.2', '203.0.113.7')).toBe('203.0.113.7')
  })

  it('ignores a forged loopback entry in front of the real client', async () => {
    expect(await ipFor('172.18.0.2', '127.0.0.1, 203.0.113.7')).toBe('203.0.113.7')
  })

  it('ignores X-Forwarded-For from a client that connects directly', async () => {
    expect(await ipFor('203.0.113.9', '127.0.0.1')).toBe('203.0.113.9')
  })
})
