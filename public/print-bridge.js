#!/usr/bin/env node
// Local EasyPOS print bridge. Requires Node.js 20+ and PowerShell on Windows or CUPS for local Unix printers.
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createConnection, isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildCashierTicket, buildKitchenTicket } from './escpos-templates.js';

const exec = promisify(execFile);
const base = String(process.env.EASYPOS_URL || '').replace(/\/$/, '');
const token = process.env.EASYPOS_BRIDGE_TOKEN || '';
if (!/^https:\/\//i.test(base) || !token) {
  console.error('Set EASYPOS_URL and EASYPOS_BRIDGE_TOKEN before starting the bridge.');
  process.exit(2);
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const windows = process.platform === 'win32';
const printAlert = process.env.EASYPOS_PRINT_BEEP === '0'
  ? Buffer.alloc(0)
  : Buffer.from([0x1b, 0x42, 0x02, 0x02]);
const archivePath = join(dirname(fileURLToPath(import.meta.url)), 'musteriler.json');
const LOCAL_PORT = Number(process.env.EASYPOS_CUSTOMER_PORT || 4789);
const approvedOrigin = 'https://easpos2.pizzalocaleyelki.workers.dev';
let archiveWrite = Promise.resolve();

function normalizeText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
}

function archiveKey(customer) {
  const phone = archivePhone(customer.phone, customer.platform, customer.platforms);
  return phone.length >= 8 ? 'tel:' + phone : 'ad:' + normalizeText(customer.name) + '|adres:' + normalizeText(customer.address);
}

function archivePhone(value, platform, platforms) {
  const phone = String(value || '').replace(/\D/g, '').slice(0, 15);
  const isTrendyol = normalizeText([platform, ...(Array.isArray(platforms) ? platforms : [])].join(' ')).includes('trendyol');
  return isTrendyol && phone.endsWith('8502419090') ? '' : phone;
}

async function readCustomerFile() {
  try {
    const rows = JSON.parse(await readFile(archivePath, 'utf8'));
    return Array.isArray(rows) ? rows : [];
  } catch (error) {
    if (error?.code !== 'ENOENT') console.error('Local customer archive could not be read.');
    return [];
  }
}

function isTableCustomer(name) {
  return /^masa\s*\d*/i.test(String(name || '').trim());
}

async function readCustomers() {
  return (await readCustomerFile()).filter((row) => !isTableCustomer(row?.name));
}

async function saveCustomers(rows) {
  const temporary = archivePath + '.tmp';
  await writeFile(temporary, JSON.stringify(rows, null, 2), { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, archivePath);
}

async function upsertCustomers(entries) {
  archiveWrite = archiveWrite.catch(() => {}).then(async () => {
    const rows = await readCustomers();
    const saved = [];
    for (const entry of entries) {
      const customer = {
        name: String(entry?.name ?? entry?.customer ?? entry?.customerName ?? '').trim().slice(0, 90),
        phone: String(entry?.phone || '').replace(/[^\d+]/g, '').slice(0, 30),
        address: String(entry?.address ?? entry?.area ?? '').trim().slice(0, 240),
        platform: String(entry?.platform || 'Restoran').trim().slice(0, 40),
      };
      if (archivePhone(customer.phone, customer.platform, entry?.platforms) === '') customer.phone = '';
      if (!customer.name || isTableCustomer(customer.name)) continue;
      const key = archiveKey(customer);
      const orderId = String(entry?.orderId || entry?.order_id || '');
      const when = Number(entry?.lastOrderAt ?? entry?.createdAt ?? entry?.created) || Date.now();
      const existing = rows.find((row) => row.id === key || archiveKey(row) === key);
      const row = existing || { id: key, platforms: [], orderCount: 0, lastOrderAt: 0, _orderIds: [] };
      row.name = customer.name || row.name;
      row.phone = customer.phone || row.phone || '';
      row.address = customer.address || row.address || '';
      row.platforms = [...new Set([...(row.platforms || []), row.platform, customer.platform].filter(Boolean))];
      row.platform = customer.platform || row.platform || 'Restoran';
      row.updatedAt = Date.now();
      if (orderId) {
        row._orderIds = Array.isArray(row._orderIds) ? row._orderIds : [];
        if (!row._orderIds.includes(orderId)) {
          row._orderIds.push(orderId);
          if (row._orderIds.length > 1000) row._orderIds = row._orderIds.slice(-1000);
          row.orderCount = (Number(row.orderCount) || 0) + 1;
        }
        row.lastOrderAt = Math.max(Number(row.lastOrderAt) || 0, when);
      }
      if (!existing) rows.push(row);
      saved.push(row);
    }
    if (saved.length) {
      rows.sort((a, b) => String(a.name).localeCompare(String(b.name), 'tr'));
      await saveCustomers(rows);
    }
    return saved;
  });
  return await archiveWrite;
}

async function upsertCustomer(input, orderId = '') {
  const saved = await upsertCustomers([{ ...input, orderId: orderId || input?.orderId || '' }]);
  return saved[0] || null;
}

async function cleanupCustomerArchive() {
  archiveWrite = archiveWrite.catch(() => {}).then(async () => {
    const rows = await readCustomerFile();
    const byKey = new Map();
    for (const source of rows) {
      if (!source?.name || isTableCustomer(source.name)) continue;
      const row = { ...source, phone: archivePhone(source.phone, source.platform, source.platforms) };
      const key = archiveKey(row), existing = byKey.get(key);
      if (!existing) byKey.set(key, row);
      else {
        existing.orderCount = Math.max(Number(existing.orderCount) || 0, Number(row.orderCount) || 0);
        existing.lastOrderAt = Math.max(Number(existing.lastOrderAt) || 0, Number(row.lastOrderAt) || 0);
        existing.platforms = [...new Set([...(existing.platforms || []), ...(row.platforms || []), existing.platform, row.platform].filter(Boolean))];
      }
    }
    const customers = [...byKey.values()];
    if (customers.length !== rows.length || customers.some((row, index) => row.phone !== rows[index]?.phone)) await saveCustomers(customers);
  });
  await archiveWrite;
}

function sendJson(response, status, value, origin) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
  });
  response.end(JSON.stringify(value));
}

function allowedOrigin(value) {
  if (!value) return '';
  if (value === approvedOrigin) return value;
  try {
    const parsed = new URL(value);
    return parsed.hostname === 'localhost' ? value : '';
  } catch { return ''; }
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 65536) throw new Error('request_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

await cleanupCustomerArchive();

const customerServer = createServer(async (request, response) => {
  const origin = allowedOrigin(request.headers.origin);
  if (request.headers.origin && !origin) return sendJson(response, 403, { error: 'Origin not allowed.' });
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    response.setHeader('Access-Control-Allow-Private-Network', 'true');
    response.setHeader('Access-Control-Max-Age', '600');
    response.setHeader('Vary', 'Origin');
  }
  if (request.method === 'OPTIONS') { response.writeHead(204); return response.end(); }
  const url = new URL(request.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/customers' && request.method === 'GET') {
    const phone = String(url.searchParams.get('phone') || '').replace(/\D/g, '');
    const query = normalizeText(url.searchParams.get('q'));
    const customers = await readCustomers();
    const filtered = customers.filter((row) => (!phone || String(row.phone || '').replace(/\D/g, '').includes(phone)) && (!query || normalizeText([row.name, row.phone, row.address].join(' ')).includes(query)));
    return sendJson(response, 200, { customers: filtered }, origin);
  }
  if (url.pathname === '/customers/upsert' && request.method === 'POST') {
    try {
      const input = await readJson(request);
      const isBulk = Array.isArray(input) || Array.isArray(input?.customers);
      const entries = Array.isArray(input) ? input : Array.isArray(input?.customers) ? input.customers : [input];
      if (!entries.length || entries.length > 40) return sendJson(response, 413, { error: 'Customer batch must contain 1 to 40 entries.' }, origin);
      const saved = await upsertCustomers(entries);
      if (!isBulk && !saved[0]) return sendJson(response, 422, { error: 'Customer name is required.' }, origin);
      return sendJson(response, 200, isBulk ? { ok: true, imported: saved.length, skipped: entries.length - saved.length } : { ok: true, customer: saved[0] }, origin);
    } catch (error) {
      return sendJson(response, error?.message === 'request_too_large' ? 413 : 400, { error: 'Invalid customer request.' }, origin);
    }
  }
  const remove = url.pathname.match(/^\/customers\/([^/]+)$/);
  if (remove && request.method === 'DELETE') {
    const id = decodeURIComponent(remove[1]);
    archiveWrite = archiveWrite.catch(() => {}).then(async () => saveCustomers((await readCustomers()).filter((row) => row.id !== id)));
    await archiveWrite;
    return sendJson(response, 200, { ok: true }, origin);
  }
  return sendJson(response, 404, { error: 'Not found.' }, origin);
});
customerServer.listen(LOCAL_PORT, '127.0.0.1', () => console.log('EasyPOS local customer archive listening on 127.0.0.1:' + LOCAL_PORT));

function buildTicketBuffer(job) {
  const raw = String(job.content || '');
  const marker = '\n__ESCPOS_JSON__:';
  const idx = raw.indexOf(marker);
  if (idx !== -1) {
    try {
      const payload = JSON.parse(raw.slice(idx + marker.length).trim());
      const bName = payload.brand === 'mixed'
        ? 'EASY WINGY x EASY MACARONI'
        : payload.brand === 'mac'
          ? 'EASY MACARONI'
          : 'EASY WINGY';
      const body = job.printer_type === 'Mutfak'
        ? buildKitchenTicket(payload, { name: bName })
        : buildCashierTicket(payload, { name: bName });
      return Buffer.concat([body, printAlert]);
    } catch {}
  }
  const fallbackText = idx !== -1 ? raw.slice(0, idx) : raw;
  return Buffer.concat([
    Buffer.from([0x1b, 0x40]),
    Buffer.from(fallbackText, 'utf8'),
    printAlert,
  ]);
}

async function archivePrintJob(job) {
  const content = String(job.content || '');
  const marker = '\n__ESCPOS_JSON__:';
  const index = content.indexOf(marker);
  const text = index < 0 ? content : content.slice(0, index);
  const printed = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(Müşteri|Musteri|Telefon|Tel|Adres|Kanal)\s*:\s*(.*)$/i);
    if (!match) continue;
    const field = normalizeText(match[1]);
    if (field === 'musteri') printed.name ||= match[2].trim();
    else if (field === 'telefon' || field === 'tel') printed.phone ||= match[2].trim();
    else if (field === 'adres') printed.address ||= match[2].trim();
    else if (field === 'kanal') printed.platform ||= match[2].trim();
  }
  let payload = {};
  try {
    if (index >= 0) payload = JSON.parse(content.slice(index + marker.length).trim());
  } catch {
    // Use the human-readable ticket fields when its structured payload is absent or malformed.
  }
  const name = job.customer || job.customer_name || payload.customerName || printed.name;
  if (job.service_type === 'table' || !name || isTableCustomer(name)) return;
  try {
    await upsertCustomer({
      name,
      phone: job.phone || job.customer_phone || payload.phone || printed.phone,
      address: job.area || job.customer_address || payload.address || printed.address,
      platform: job.platform || job.order_platform || payload.channel || printed.platform || 'Restoran',
      lastOrderAt: job.order_created || payload.createdAt || job.created_at,
    }, job.order_id || payload.orderNo || '');
  } catch {
    console.error('A print job could not be added to the local customer archive.');
  }
}

async function printers() {
  try {
    if (windows) {
      const command = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Printer -ErrorAction Stop | ForEach-Object { $_.Name }';
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 5000, windowsHide: true });
      return stdout.split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
    }
    const { stdout } = await exec('lpstat', ['-p'], { timeout: 5000 });
    return [...stdout.matchAll(/printer\s+([^\s]+)\s+/g)].map((match) => match[1]);
  } catch {
    return [];
  }
}

function printEthernet(job) {
  const address = job.printer_address.trim();
  const match = address.match(/^(?:\[([^\]]+)\]|([^:]+))(?::(\d+))?$/);
  const host = isIP(address) ? address : match?.[1] || match?.[2];
  const port = isIP(address) ? 9100 : Number(match?.[3] ?? 9100);
  if (!host || !isIP(host) || port < 1 || port > 65535) {
    throw new Error('Geçersiz Ethernet yazıcı adresi: ' + address);
  }
  const ticket = buildTicketBuffer(job);
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    socket.setTimeout(5000, () => socket.destroy(new Error('Yazıcı bağlantısı zaman aşımına uğradı.')));
    socket.once('error', reject);
    socket.once('close', () => reject(new Error('Yazıcı bağlantısı erken kapandı.')));
    socket.once('connect', () => {
      socket.end(ticket, () => {
        if (socket.destroyed) return;
        resolve();
        socket.destroy();
      });
    });
  });
}

const heartbeatInterval = 45_000;
const heartbeatRetryDelay = 5_000;
let lastReportedPrinters;
let lastHeartbeat = -Infinity;
let heartbeatRetryAt = -Infinity;
let heartbeatInFlight = false;

async function report(names) {
  const printers = [...new Set(names)].sort();
  const signature = JSON.stringify(printers);
  const now = performance.now();
  if (heartbeatInFlight || now < heartbeatRetryAt
      || (signature === lastReportedPrinters && now - lastHeartbeat < heartbeatInterval)) return;
  heartbeatInFlight = true;
  try {
    const response = await fetch(base + '/api/print-bridge/heartbeat', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ printers }),
      signal: AbortSignal.timeout(4_000),
    });
    if (response.ok) {
      lastReportedPrinters = signature;
      lastHeartbeat = now;
      heartbeatRetryAt = -Infinity;
    } else {
      heartbeatRetryAt = performance.now() + heartbeatRetryDelay;
    }
  } catch {
    heartbeatRetryAt = performance.now() + heartbeatRetryDelay;
  } finally {
    heartbeatInFlight = false;
  }
}
async function ack(id, ok, error = '') { try { await fetch(base + '/api/print-queue', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ok, error }) }); } catch {} }
async function print(job) {
  const buf = buildTicketBuffer(job);
  return new Promise((resolve, reject) => {
    const child = spawn('lp', ['-d', job.printer_name, '-o', 'raw'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', (chunk) => (error += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(error || 'lp exited ' + code))));
    child.stdin.end(buf);
  });
}

console.log('EasyPOS Local Print Bridge started. Printer names and tokens are not logged.');
while (true) {
  const detected = await printers();
  void report(detected); // Presence reporting must not delay receipt polling.
  try {
    const response = await fetch(base + '/api/print-queue', { headers: { Authorization: 'Bearer ' + token } });
    if (response.ok) {
      const { jobs = [] } = await response.json();
      for (const job of jobs) {
        await archivePrintJob(job);
        const ethernet = Boolean(job.printer_address?.trim());
        if (!ethernet && (windows || !detected.includes(job.printer_name))) continue;
        try {
          if (ethernet) await printEthernet(job);
          else await print(job);
          await ack(job.id, true);
        } catch (error) {
          await ack(job.id, false, String(error?.message || error).slice(0, 250));
        }
      }
    }
  } catch {}
  await delay(1500);
}
