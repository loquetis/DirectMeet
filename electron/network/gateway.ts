import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { isIpv4 } from './ipv4';

const execFileAsync = promisify(execFile);

export type GatewayPlatform = NodeJS.Platform;

export interface GatewayDetectOptions {
  platform?: GatewayPlatform;
  readFile?: (path: string) => Promise<string>;
  execFile?: (file: string, args: string[]) => Promise<string>;
}

interface RouteCandidate {
  gateway: string;
  metric: number;
}

function parseMetric(value: string | undefined): number {
  const metric = Number(value);
  return Number.isFinite(metric) ? metric : 0;
}

function pickBest(candidates: RouteCandidate[]): string | null {
  const usable = candidates.filter((item) => isIpv4(item.gateway) && item.gateway !== '0.0.0.0');
  if (usable.length === 0) return null;
  usable.sort((a, b) => a.metric - b.metric);
  return usable[0]!.gateway;
}

export function hexToIpv4LittleEndian(hex: string): string | null {
  if (!/^[0-9A-Fa-f]{8}$/.test(hex)) return null;
  const value = Number.parseInt(hex, 16);
  return `${value & 255}.${(value >> 8) & 255}.${(value >> 16) & 255}.${(value >> 24) & 255}`;
}

export function parseLinuxProcNetRoute(content: string): string | null {
  const candidates: RouteCandidate[] = [];
  for (const line of content.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 8 || parts[0] === 'Iface') continue;
    const destination = parts[1];
    const gatewayHex = parts[2];
    const flags = Number.parseInt(parts[3] ?? '', 16);
    const metric = parseMetric(parts[6]);
    if (destination !== '00000000' || !gatewayHex) continue;
    if (!Number.isNaN(flags) && (flags & 0x2) === 0) continue;
    const gateway = hexToIpv4LittleEndian(gatewayHex);
    if (gateway) candidates.push({ gateway, metric });
  }
  return pickBest(candidates);
}

export function parseLinuxIpRoute(output: string): string | null {
  const candidates: RouteCandidate[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^default\s+via\s+(\d{1,3}(?:\.\d{1,3}){3})\b(.*)$/.exec(line.trim());
    if (!match) continue;
    const metricMatch = /\bmetric\s+(\d+)/.exec(match[2] ?? '');
    candidates.push({ gateway: match[1]!, metric: parseMetric(metricMatch?.[1]) });
  }
  return pickBest(candidates);
}

export function parseDarwinRouteGet(output: string): string | null {
  const match = /^\s*gateway:\s+(\d{1,3}(?:\.\d{1,3}){3})\s*$/m.exec(output);
  return match && isIpv4(match[1]!) ? match[1]! : null;
}

export function parseDarwinNetstat(output: string): string | null {
  const candidates: RouteCandidate[] = [];
  for (const line of output.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const destination = parts[0];
    const gateway = parts[1];
    if ((destination === 'default' || destination === '0.0.0.0') && gateway && isIpv4(gateway)) {
      candidates.push({ gateway, metric: 0 });
    }
  }
  return pickBest(candidates);
}

export function parseWindowsRoutePrint(output: string): string | null {
  const candidates: RouteCandidate[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match =
      /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\d+)\s*$/.exec(
        line,
      );
    if (!match) continue;
    candidates.push({ gateway: match[1]!, metric: parseMetric(match[3]) });
  }
  return pickBest(candidates);
}

export function parseWindowsNetstat(output: string): string | null {
  return parseWindowsRoutePrint(output);
}

export function parseWindowsPowerShell(output: string): string | null {
  const match = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(output.trim());
  return match && isIpv4(match[1]!) && match[1] !== '0.0.0.0' ? match[1]! : null;
}

async function defaultReadFile(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

async function defaultExecFile(file: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    timeout: 2500,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  return String(stdout);
}

async function tryRead(
  reader: (path: string) => Promise<string>,
  path: string,
  parse: (content: string) => string | null,
): Promise<string | null> {
  try {
    return parse(await reader(path));
  } catch {
    return null;
  }
}

async function tryExec(
  runner: (file: string, args: string[]) => Promise<string>,
  file: string,
  args: string[],
  parse: (content: string) => string | null,
): Promise<string | null> {
  try {
    return parse(await runner(file, args));
  } catch {
    return null;
  }
}

export async function detectDefaultGateway(options: GatewayDetectOptions = {}): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const reader = options.readFile ?? defaultReadFile;
  const runner = options.execFile ?? defaultExecFile;

  if (platform === 'win32') {
    return (
      (await tryExec(runner, 'route', ['print', '-4'], parseWindowsRoutePrint)) ??
      (await tryExec(
        runner,
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric, InterfaceMetric | Select-Object -First 1 -ExpandProperty NextHop)",
        ],
        parseWindowsPowerShell,
      )) ??
      (await tryExec(runner, 'netstat', ['-rn'], parseWindowsNetstat))
    );
  }

  if (platform === 'darwin') {
    return (
      (await tryExec(runner, 'route', ['-n', 'get', 'default'], parseDarwinRouteGet)) ??
      (await tryExec(runner, 'netstat', ['-rn', '-f', 'inet'], parseDarwinNetstat))
    );
  }

  return (
    (await tryRead(reader, '/proc/net/route', parseLinuxProcNetRoute)) ??
    (await tryExec(runner, 'ip', ['-4', 'route', 'show', 'default'], parseLinuxIpRoute)) ??
    (await tryExec(runner, 'netstat', ['-rn'], parseDarwinNetstat))
  );
}
