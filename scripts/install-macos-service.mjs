import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

const action = process.argv[2] ?? 'install';
const repo = path.resolve(import.meta.dirname, '..');
const label = 'com.document-agent-chat.server';
const launchAgents = path.join(homedir(), 'Library', 'LaunchAgents');
const plistPath = path.join(launchAgents, `${label}.plist`);
const logDirectory = path.join(homedir(), '.document-agent-chat');
const uid = process.getuid();
if (!uid) throw new Error('Run this script as your normal macOS user, not root.');

if (action === 'uninstall') {
  try { execFileSync('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' }); } catch {}
  rmSync(plistPath, { force: true });
  console.log(`Removed ${label}.`);
  process.exit(0);
}
if (action !== 'install') throw new Error('Usage: node scripts/install-macos-service.mjs [install|uninstall]');

const xmlEscape = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
mkdirSync(launchAgents, { recursive: true });
mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>${xmlEscape(process.execPath)}</string><string>${xmlEscape(path.join(repo, 'dist/server.js'))}</string></array>
  <key>WorkingDirectory</key><string>${xmlEscape(repo)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>EnvironmentVariables</key><dict><key>HOME</key><string>${xmlEscape(homedir())}</string><key>NODE_ENV</key><string>production</string></dict>
  <key>StandardOutPath</key><string>${xmlEscape(path.join(logDirectory, 'server.log'))}</string>
  <key>StandardErrorPath</key><string>${xmlEscape(path.join(logDirectory, 'server-error.log'))}</string>
</dict></plist>\n`;
writeFileSync(plistPath, plist, { mode: 0o600 });
try { execFileSync('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' }); } catch {}
execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
console.log(`Installed ${label}. Logs: ${logDirectory}`);
