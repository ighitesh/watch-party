import { loadConfig } from './config.ts'
import { startInstance } from './server.ts'

const inst = await startInstance(loadConfig(process.env))
console.log(`watch-party ${inst.config.instanceId} listening on ${inst.port}`)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => inst.close().then(() => process.exit(0)))
