import { runCli } from './cli.js';
import { EXIT, errorEnvelope } from './output.js';

if (typeof fetch !== 'function') {
  const envelope = errorEnvelope('startup', EXIT.unsupported, `Node.js ${process.version} has no fetch; run this script with Node.js 18 or later.`);
  process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
  process.exit(EXIT.unsupported);
}

const result = await runCli(process.argv.slice(2), { fetch, now: () => new Date() });
process.stdout.write(`${JSON.stringify(result.output, null, 2)}\n`);
process.exitCode = result.exitCode;
