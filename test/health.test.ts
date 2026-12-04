import { startTestInstance } from './helpers.ts'

test('health reports the instance id', async () => {
  const inst = await startTestInstance({ instanceId: 'h1' })
  try {
    const res = await fetch(`${inst.url}/health`)
    expect(await res.json()).toEqual({ instanceId: 'h1' })
  } finally {
    await inst.close()
  }
})
