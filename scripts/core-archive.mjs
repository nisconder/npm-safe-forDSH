// Read the short-path USTAR archives emitted by the shared core's pack step.
// No extraction or code execution. Reject unsupported record types instead of guessing their paths.
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'

const block = 512
const maxBytes = 20 * 1024 * 1024
const maxExpanded = 50 * 1024 * 1024
const validVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/
const utf8 = new TextDecoder('utf-8', { fatal: true })

function field(bytes) {
  const end = bytes.indexOf(0)
  if (end < 0) return utf8.decode(bytes)
  if (bytes.subarray(end).some(byte => byte !== 0 && byte !== 32)) throw new Error('Invalid tar field padding')
  return utf8.decode(bytes.subarray(0, end))
}

function octal(bytes) {
  const value = field(bytes).trim()
  if (!/^[0-7]+$/.test(value)) throw new Error('Invalid tar numeric field')
  return Number.parseInt(value, 8)
}

export function readEntries(archive) {
  const entries = new Map()
  const seen = new Set()
  if (archive.length % block) throw new Error('Truncated package archive')
  for (let offset = 0; offset + block <= archive.length;) {
    const header = archive.subarray(offset, offset + block)
    if (header.every(byte => byte === 0)) {
      if (archive.length - offset < block * 2 || archive.subarray(offset).some(byte => byte !== 0)) {
        throw new Error('Invalid end of package archive')
      }
      return entries
    }
    const checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0)
    if (octal(header.subarray(148, 156)) !== checksum) throw new Error('Invalid tar header checksum')
    if (field(header.subarray(257, 263)) !== 'ustar' || ![0, 48, 53].includes(header[156])) {
      throw new Error('Unsupported archive format, link or special record')
    }
    const prefix = field(header.subarray(345, 500))
    const name = (prefix ? prefix + '/' : '') + field(header.subarray(0, 100))
    const directory = header[156] === 53
    const path = directory ? name.replace(/\/$/, '') : name
    const segments = path.split('/')
    if (segments[0] !== 'package' || (!directory && segments.length < 2) ||
        segments.some(s => !s || s === '.' || s === '..' || /[. ]$|[\\:\x00-\x1f]/.test(s) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))) {
      throw new Error('Unsafe archive entry name: ' + name)
    }
    const folded = path.toLowerCase()
    if (seen.has(folded)) throw new Error('Duplicate archive entry: ' + name)
    seen.add(folded)
    if (seen.size > 5000) throw new Error('Too many archive entries')
    const size = octal(header.subarray(124, 136))
    offset += block
    if (size > archive.length - offset || (directory && size !== 0)) throw new Error('Invalid archive entry size')
    if (!directory) entries.set(path, archive.subarray(offset, offset + size))
    offset += Math.ceil(size / block) * block
  }
  throw new Error('Missing end of package archive')
}

export function filenameFor(version) {
  if (typeof version !== 'string' || !validVersion.test(version)) throw new Error('Expected an exact core version')
  return 'npm-safe-core-' + version + '.tgz'
}

export async function readCoreArchive(input) {
  const info = await stat(input)
  if (!info.isFile() || info.size > maxBytes) throw new Error('Expected a core archive no larger than 20 MiB')
  const bytes = await readFile(input)
  const entries = readEntries(gunzipSync(bytes, { maxOutputLength: maxExpanded }))
  const manifest = JSON.parse(utf8.decode(entries.get('package/package.json') ?? Buffer.from('{}')))
  if (manifest.name !== '@npm-safe/core') throw new Error('Expected an @npm-safe/core tarball')
  for (const path of ['package/dist/index.js', 'package/dist/index.d.ts']) {
    if (!entries.get(path)?.length) throw new Error('Missing built core entrypoint: ' + path)
  }
  const filename = filenameFor(manifest.version)
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  return { manifest, filename, integrity, entries, bytes }
}
