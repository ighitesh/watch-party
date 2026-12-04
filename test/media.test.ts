import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startTestInstance } from './helpers.ts'
import type { Instance } from '../src/server.ts'

let inst: Instance
beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wp-media-'))
  await writeFile(join(dir, 'bbb.mp4'), Buffer.alloc(1000, 7))
  inst = await startTestInstance({ mediaDir: dir })
})
afterAll(async () => { await inst.close() })

test('serves media with range requests', async () => {
  const res = await fetch(`${inst.url}/media/bbb.mp4`, { headers: { range: 'bytes=0-99' } })
  expect(res.status).toBe(206)
  expect(res.headers.get('content-range')).toBe('bytes 0-99/1000')
  expect((await res.arrayBuffer()).byteLength).toBe(100)
})

test('rejects unsatisfiable range', async () => {
  const res = await fetch(`${inst.url}/media/bbb.mp4`, { headers: { range: 'bytes=5000-6000' } })
  expect(res.status).toBe(416)
})

test('missing movie is 404', async () => {
  expect((await fetch(`${inst.url}/media/ed.mp4`)).status).toBe(404)
})

test('media cannot escape its folder', async () => {
  expect((await fetch(`${inst.url}/media/..%2fpackage.json`)).status).toBe(404)
})
