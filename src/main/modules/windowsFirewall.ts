/**
 * Windows Firewall inbound rule helper ported from Namida's `sync_windows_firewall.dart`.
 * Uses `child_process.execFile` with `powershell.exe -NoProfile -NonInteractive -Command`
 * to avoid shell injection on Windows, and gracefully no-ops on non-Windows platforms.
 */

import { execFile } from 'child_process';

export const DEFAULT_FIREWALL_RULE_NAME = 'Music Manager';
const DEFAULT_CHECK_TIMEOUT_MS = 15000;
const DEFAULT_ALLOW_TIMEOUT_MS = 120000;

export interface FirewallCheckResult {
  supported: boolean;
  allowed: boolean | null;
  ruleName: string;
  executablePath: string;
  error?: string;
}

export interface FirewallActionResult {
  supported: boolean;
  success: boolean;
  ruleName: string;
  executablePath: string;
  error?: string;
}

/**
 * Escapes a string for safe embedding inside a PowerShell single-quoted literal (`'...'`).
 * Also strips null bytes and control newlines that could disrupt script structure.
 */
export function escapePowerShellSingleQuoted(value: string): string {
  return String(value || '')
    .replace(/[\r\n\0]/g, '')
    .replace(/'/g, "''");
}

/**
 * Builds the PowerShell command that inspects whether an enabled Inbound Allow rule
 * exists (and no enabled Inbound Block rule exists) for `executablePath`.
 */
export function buildFirewallCheckCommand(executablePath: string): string {
  const escapedExe = escapePowerShellSingleQuoted(executablePath);
  return [
    `$rules = @(Get-NetFirewallApplicationFilter -Program '${escapedExe}' -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' })`,
    `$isAllowed = ($rules | Where-Object Action -eq 'Allow') -and -not ($rules | Where-Object Action -eq 'Block')`,
    `if ($isAllowed) { 'allowed' } else { 'blocked' }`
  ].join('; ');
}

/**
 * Builds the PowerShell command that replaces existing Inbound firewall rules for
 * `executablePath` with a clean Allow rule.
 */
export function buildFirewallAllowCommand(
  executablePath: string,
  ruleName: string = DEFAULT_FIREWALL_RULE_NAME
): string {
  const escapedExe = escapePowerShellSingleQuoted(executablePath);
  const escapedRule = escapePowerShellSingleQuoted(ruleName || DEFAULT_FIREWALL_RULE_NAME);
  return [
    `$exe = '${escapedExe}'`,
    `Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object Direction -eq 'Inbound' | Remove-NetFirewallRule`,
    `New-NetFirewallRule -DisplayName '${escapedRule}' -Direction Inbound -Program $exe -Action Allow -Profile Any | Out-Null`
  ].join('; ');
}

function encodePowerShellUtf16Base64(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function runPowerShellCommand(command: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr?.trim() || error.message));
          return;
        }
        resolve(String(stdout || '').trim());
      }
    );
  });
}

/**
 * Returns `true` when Windows Firewall has no enabled Inbound Allow rule (or has an active Block rule)
 * for `executablePath`, `false` when allowed, and `null` on non-Windows platforms or check errors.
 */
export async function isWindowsFirewallBlocking(
  executablePath: string = process.execPath
): Promise<boolean | null> {
  if (process.platform !== 'win32') {
    return null;
  }

  try {
    const output = await runPowerShellCommand(
      buildFirewallCheckCommand(executablePath),
      DEFAULT_CHECK_TIMEOUT_MS
    );
    if (output === 'allowed') return false;
    if (output === 'blocked') return true;
    return null;
  } catch {
    return null;
  }
}

/**
 * Checks the inbound Windows Firewall rule state for `executablePath`.
 */
export async function checkWindowsFirewallRule(
  executablePath: string = process.execPath,
  ruleName: string = DEFAULT_FIREWALL_RULE_NAME
): Promise<FirewallCheckResult> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      allowed: null,
      ruleName,
      executablePath
    };
  }

  try {
    const output = await runPowerShellCommand(
      buildFirewallCheckCommand(executablePath),
      DEFAULT_CHECK_TIMEOUT_MS
    );
    const allowed = output === 'allowed' ? true : output === 'blocked' ? false : null;
    return {
      supported: true,
      allowed,
      ruleName,
      executablePath
    };
  } catch (err) {
    return {
      supported: true,
      allowed: null,
      ruleName,
      executablePath,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

/**
 * Adds (or replaces) the Windows Firewall Inbound Allow rule for `executablePath`.
 * When `options.elevate` is true (default), triggers a UAC-elevated PowerShell invocation
 * using an encoded UTF-16LE command to avoid any shell quoting issues.
 */
export async function ensureWindowsFirewallRule(
  executablePath: string = process.execPath,
  ruleName: string = DEFAULT_FIREWALL_RULE_NAME,
  options?: { elevate?: boolean; timeoutMs?: number }
): Promise<FirewallActionResult> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      success: false,
      ruleName,
      executablePath,
      error: 'Windows Firewall management is only supported on win32'
    };
  }

  const elevate = options?.elevate !== false;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_ALLOW_TIMEOUT_MS;
  const allowScript = buildFirewallAllowCommand(executablePath, ruleName);

  const finalCommand = elevate
    ? `Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', '${encodePowerShellUtf16Base64(allowScript)}'`
    : allowScript;

  try {
    await runPowerShellCommand(finalCommand, timeoutMs);
    return {
      supported: true,
      success: true,
      ruleName,
      executablePath
    };
  } catch (err) {
    return {
      supported: true,
      success: false,
      ruleName,
      executablePath,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
