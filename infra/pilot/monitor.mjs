import { readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:tls';

const marker = '/tmp/smpl-monitor.json';
const maxBackupAgeMs = 13 * 60 * 60 * 1000;
const probeIntervalMs = 15000;

if (process.argv[2] === 'health') {
  const { ok, at } = JSON.parse(await readFile(marker, 'utf8'));
  process.exitCode = ok && Date.now() - at < 45000 ? 0 : 1;
} else {
  async function apiReady() {
    const response = await fetch('http://api:3001/health/ready', { signal: AbortSignal.timeout(4000) });
    return response.ok && (await response.json()).status === 'ready';
  }

  async function storefrontServing() {
    const response = await fetch('http://storefront:3020/robots.txt', { signal: AbortSignal.timeout(4000) });
    return response.ok;
  }

  async function backupFresh() {
    const stamp = Number(await readFile('/backups/last-success', 'utf8')) * 1000;
    return stamp > 0 && Date.now() >= stamp && Date.now() - stamp <= maxBackupAgeMs;
  }

  function gatewayListening() {
    return new Promise((resolve) => {
      // Check certificate expiry here. The external smoke test verifies trust and access control.
      const socket = connect({ host: 'gateway', port: 443, servername: process.env.PILOT_HOST, rejectUnauthorized: false });
      socket.setTimeout(4000, () => socket.destroy());
      socket.on('error', () => resolve(false));
      socket.on('close', () => resolve(false));
      socket.on('secureConnect', () => {
        const certificate = socket.getPeerCertificate();
        resolve(Date.parse(certificate.valid_to) > Date.now());
        socket.destroy();
      });
    });
  }

  let previous;
  async function probe() {
    const checks = await Promise.allSettled([apiReady(), storefrontServing(), backupFresh(), gatewayListening()]);
    const [api, storefront, backup, gateway] = checks.map((result) => result.status === 'fulfilled' && result.value === true);
    const state = { api, storefront, backup, gateway, ok: api && storefront && backup && gateway };
    const serialized = JSON.stringify(state);
    if (serialized !== previous) console.log(JSON.stringify({ ...state, at: new Date().toISOString() }));
    previous = serialized;
    await writeFile(marker, JSON.stringify({ ...state, at: Date.now() }));
    setTimeout(probe, probeIntervalMs);
  }
  await probe();
}
