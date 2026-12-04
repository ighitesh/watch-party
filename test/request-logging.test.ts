import { spawn } from 'node:child_process'
import { once } from 'node:events'

/** Starts `node src/main.ts` like the container does, makes the requests, stops it, and returns what it printed. */
async function runAndRequest(extraEnv: Record<string, string>, extraRequests: (RequestInit & { path: string })[] = []): Promise<string[]> {
  const child = spawn(process.execPath, ['src/main.ts'], {
    env: {
      PATH: process.env.PATH,
      PORT: '0',
      INSTANCE_ID: `log-test-${process.pid}`,
      DATABASE_URL: process.env.DATABASE_URL,
      REDIS_URL: process.env.REDIS_URL,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const lines: string[] = []
  let buffered = ''
  child.stdout.setEncoding('utf8')
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout.on('data', (chunk: string) => {
      buffered += chunk
      const parts = buffered.split('\n')
      buffered = parts.pop()!
      for (const line of parts) {
        lines.push(line)
        const m = line.match(/listening on (\d+)/)
        if (m) resolve(Number(m[1]))
      }
    })
    child.once('exit', (code) => reject(new Error(`instance exited early (${code})`)))
  })
  const res = await fetch(`http://localhost:${port}/health`)
  expect(res.status).toBe(200)
  for (const { path, ...init } of extraRequests) await (await fetch(`http://localhost:${port}${path}`, init)).arrayBuffer()
  await new Promise((r) => setTimeout(r, 200))
  child.kill('SIGTERM')
  await once(child, 'exit')
  return lines
}

const json = (lines: string[]) => lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))

test('LOG_REQUESTS=1 logs each request with method, url, status and response time', async () => {
  const logs = json(await runAndRequest({ LOG_REQUESTS: '1' }))
  const incoming = logs.find((l) => l.req?.url === '/health')
  expect(incoming).toMatchObject({ level: 30, req: { method: 'GET', url: '/health' } })
  const done = logs.find((l) => l.reqId === incoming.reqId && l.res)
  expect(done).toMatchObject({ level: 30, res: { statusCode: 200 } })
  expect(done.responseTime).toBeTypeOf('number')
}, 20000)

test('request logging is off by default', async () => {
  const lines = await runAndRequest({})
  expect(json(lines)).toEqual([])
  expect(lines.some((l) => l.includes('listening on'))).toBe(true)
}, 20000)

test('movie chunk requests are not logged; API requests still are', async () => {
  const logs = json(await runAndRequest({ LOG_REQUESTS: '1' }, [
    { path: '/media/bbb.mp4', headers: { range: 'bytes=0-99' } },
    { path: '/catalog' },
  ]))
  const urls = logs.filter((l) => l.req).map((l) => l.req.url)
  expect(urls).toEqual(expect.arrayContaining(['/health', '/catalog']))
  expect(urls.filter((u) => u.startsWith('/media/'))).toEqual([])
}, 20000)
