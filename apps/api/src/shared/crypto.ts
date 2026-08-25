import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const SCRYPT_KEY_LENGTH = 64

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function encodeBase32(value: Buffer): string {
  let bits = ''
  for (const byte of value) bits += byte.toString(2).padStart(8, '0')
  let encoded = ''
  for (let index = 0; index < bits.length; index += 5) {
    const chunk = bits.slice(index, index + 5).padEnd(5, '0')
    encoded += BASE32_ALPHABET[Number.parseInt(chunk, 2)]
  }
  return encoded
}

export function createTotpSecret(): { base64: string; base32: string } {
  const secret = randomBytes(20)
  return { base64: secret.toString('base64'), base32: encodeBase32(secret) }
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export async function hashPassword(password: string, pepper: string): Promise<string> {
  const salt = randomBytes(16)
  const derived = (await scrypt(`${password}${pepper}`, salt, SCRYPT_KEY_LENGTH)) as Buffer
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`
}

export async function verifyPassword(password: string, stored: string, pepper: string): Promise<boolean> {
  const [algorithm, saltValue, hashValue] = stored.split('$')
  if (algorithm !== 'scrypt' || !saltValue || !hashValue) return false

  const salt = Buffer.from(saltValue, 'base64url')
  const expected = Buffer.from(hashValue, 'base64url')
  const actual = (await scrypt(`${password}${pepper}`, salt, expected.length)) as Buffer
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function encryptSecret(plaintext: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [iv, tag, ciphertext].map((part) => part.toString('base64url')).join('.')
}

export function decryptSecret(payload: string, keyBase64: string): string {
  const [ivValue, tagValue, ciphertextValue] = payload.split('.')
  if (!ivValue || !tagValue || !ciphertextValue) throw new Error('Invalid encrypted payload')
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), Buffer.from(ivValue, 'base64url'))
  decipher.setAuthTag(Buffer.from(tagValue, 'base64url'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, 'base64url')),
    decipher.final(),
  ]).toString('utf8')
}

function hotp(secret: Buffer, counter: bigint, digits = 6): string {
  const counterBuffer = Buffer.alloc(8)
  counterBuffer.writeBigUInt64BE(counter)
  const digest = createHmac('sha1', secret).update(counterBuffer).digest()
  const offset = digest[digest.length - 1]! & 0x0f
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff)
  return String(binary % 10 ** digits).padStart(digits, '0')
}

export function verifyTotp(code: string, secretBase64: string, now = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false
  const secret = Buffer.from(secretBase64, 'base64')
  const currentCounter = BigInt(Math.floor(now / 30_000))
  return [-1n, 0n, 1n].some((offset) => {
    const candidate = Buffer.from(hotp(secret, currentCounter + offset))
    const submitted = Buffer.from(code)
    return candidate.length === submitted.length && timingSafeEqual(candidate, submitted)
  })
}
