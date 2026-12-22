import { readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:tls';

const marker = '/tmp/smpl-monitor.json';
const maxBackupAgeMs = 13 * 60 * 60 * 1000;
const probeIntervalMs = 15000;

if (process.argv[2] === 'health') {
  const { ok, at } = JSON.parse(await readFile(marker, 'utf8'));
  process.exitCode = ok && Date.now() - at < 45000 ? 0 : 1;
} else {
  const host = process.env.PILOT_HOST || 'localhost';
  const webhookUrl = process.env.PILOT_ALERT_WEBHOOK_URL || '';
  const telegramToken = process.env.PILOT_ALERT_TELEGRAM_TOKEN || '';
  const telegramChat = process.env.PILOT_ALERT_TELEGRAM_CHAT_ID || '';
  const confirmProbes = Number(process.env.PILOT_ALERT_CONFIRM_PROBES || 2);
  const reminderMs = Number(process.env.PILOT_ALERT_REMINDER_MINUTES || 60) * 60000;
  if (!Number.isInteger(confirmProbes) || confirmProbes < 1 || !(reminderMs > 0) || Boolean(telegramToken) !== Boolean(telegramChat)) {
    console.error(JSON.stringify({ event: 'alert_config_invalid' }));
    process.exit(2);
  }
  const channels = [
    ...(webhookUrl ? ['webhook'] : []),
    ...(telegramToken ? ['telegram'] : []),
  ];
  console.log(JSON.stringify({ event: 'monitor_started', alertChannels: channels }));

  async function apiReady() {
    const response = await fetch('http://api:3001/health/ready', { signal: AbortSignal.timeout(4000) });
    return response.ok && (await response.json()).status === 'ready';
  }

  async function fresh(file, maxAgeMs = maxBackupAgeMs) {
    const stamp = Number(await readFile(file, 'utf8')) * 1000;
    return stamp > 0 && Date.now() >= stamp && Date.now() - stamp <= maxAgeMs;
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

  const probes = {
    api: apiReady,
    backup: () => fresh('/backups/last-success'),
    gateway: gatewayListening,
    ...(process.env.PILOT_OFFSITE_CHECK === 'true' ? { offsite: () => fresh('/backups/offsite-last-success') } : {}),
    // The list of deletions is written every 5 minutes (infra/proffer/deletions.sh).
    ...(process.env.PILOT_DELETIONS_CHECK === 'true' ? { deletions: () => fresh('/backups/deletions-last-success', 2 * 60 * 60 * 1000) } : {}),
  };
  const checkNames = { api: 'API', backup: 'резервная копия', gateway: 'HTTPS-шлюз', offsite: 'копия вне хоста', deletions: 'список удалений' };
  const failing = (state) => Object.keys(probes).filter((name) => !state[name]);
  function alertText(state, reminder) {
    if (state.ok) return 'Smpl pilot ' + host + ': работа восстановлена.';
    const names = failing(state).map((name) => checkNames[name]);
    return 'Smpl pilot ' + host + ': ' + (reminder ? 'сбой продолжается' : 'сбой') + ' — ' + names.join(', ') + '.';
  }

  async function send(channel, alert) {
    const request = channel === 'webhook'
      ? [webhookUrl, { text: alert.text, content: alert.text, ...alert.payload }]
      : ['https://api.telegram.org/bot' + telegramToken + '/sendMessage',
        { chat_id: telegramChat, text: alert.text, disable_web_page_preview: true }];
    const response = await fetch(request[0], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request[1]),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
  }

  // Only the latest undelivered alert per channel is kept, so a recovery replaces an unsent failure.
  const pending = new Map();
  async function deliver() {
    for (const [channel, alert] of pending) {
      try {
        await send(channel, alert);
        pending.delete(channel);
        console.log(JSON.stringify({ event: 'alert_sent', channel, status: alert.payload.status }));
      } catch {
        console.error(JSON.stringify({ event: 'alert_failed', channel, status: alert.payload.status }));
      }
    }
  }

  // Alerts follow the set of failing checks, confirmed over several probes to ignore brief flaps.
  let previous;
  let candidate;
  let streak = 0;
  let notified = '';
  let lastAlertAt = 0;
  async function probe() {
    const names = Object.keys(probes);
    const results = await Promise.allSettled(names.map((name) => probes[name]()));
    const checks = Object.fromEntries(names.map((name, index) =>
      [name, results[index].status === 'fulfilled' && results[index].value === true]));
    const state = { ...checks, ok: Object.values(checks).every(Boolean) };
    const serialized = JSON.stringify(state);
    if (serialized !== previous) console.log(JSON.stringify({ ...state, at: new Date().toISOString() }));
    previous = serialized;
    await writeFile(marker, JSON.stringify({ ...state, at: Date.now() }));

    const key = failing(state).join(',');
    streak = key === candidate ? streak + 1 : 1;
    candidate = key;
    const now = Date.now();
    const changed = streak >= confirmProbes && key !== notified;
    const reminder = !changed && notified !== '' && key === notified && now - lastAlertAt >= reminderMs;
    if (channels.length && (changed || reminder)) {
      const alert = {
        text: alertText(state, reminder),
        payload: { status: state.ok ? 'resolved' : 'firing', host, checks, at: new Date(now).toISOString() },
      };
      for (const channel of channels) pending.set(channel, alert);
    }
    if (changed || reminder) {
      notified = key;
      lastAlertAt = now;
    }
    await deliver();
    setTimeout(probe, probeIntervalMs);
  }
  await probe();
}
