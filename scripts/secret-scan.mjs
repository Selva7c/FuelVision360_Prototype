#!/usr/bin/env node
/**
 * FuelVision 360 — Repository Secret & Credential Boundary Scanner
 *
 * Scans repository source and config files for leaked private keys, service account JSON,
 * privileged OAuth/cloud secrets, and unsafe client env exposure.
 * Note: Scoped public Firebase Web SDK configuration in firebase-applet-config.json
 * (apiKey/appId/projectId) is intentionally public by Firebase architecture and is
 * explicitly protected by Firebase Auth + Firestore Security Rules, NOT treated as a secret.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const IGNORE_DIRS = new Set([
  'node_modules',
  'dist',
  'lib',
  '.git',
  '.playwright-cli',
  '.aistudio',
]);
const IGNORE_FILES = new Set(['package-lock.json', 'bun.lock']);
const ALLOWED_PUBLIC_FIREBASE_CONFIG = new Set(['firebase-applet-config.json']);

const SECRET_PATTERNS = [
  { name: 'PEM Private Key', regex: /-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { name: 'GCP Service Account JSON', regex: /"type"\s*:\s*"service_account"/g },
  { name: 'Private Key Field', regex: /"private_key"\s*:\s*"[^"]{20,}/g },
  { name: 'GitHub PAT', regex: /\b(ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{30,})\b/g },
  { name: 'AWS Access Key ID', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Stripe Secret Key', regex: /\bsk_(live|test)_[A-Za-z0-9]{20,}\b/g },
  { name: 'OpenAI Secret Key', regex: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Google API Key Outside Public Firebase Config', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g, allowPublicFirebaseConfig: true },
  { name: 'Unsafe VITE Private Secret Env Var', regex: /\bVITE_[A-Z0-9_]*(PRIVATE_KEY|SECRET_KEY|SERVICE_ACCOUNT|ADMIN_PASSWORD)\b/g },
];

const findings = [];
let filesScanned = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (IGNORE_FILES.has(entry.name)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.pdf', '.xlsx', '.woff', '.woff2', '.webm', '.tar', '.gz'].includes(ext)) {
      continue;
    }
    const rel = path.relative(ROOT, full);
    if (rel === 'scripts/secret-scan.mjs') continue;
    const content = fs.readFileSync(full, 'utf8');
    filesScanned++;

    for (const rule of SECRET_PATTERNS) {
      if (rule.allowPublicFirebaseConfig && ALLOWED_PUBLIC_FIREBASE_CONFIG.has(rel)) {
        continue;
      }
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(content)) !== null) {
        const line = content.slice(0, match.index).split('\n').length;
        findings.push({
          file: rel,
          line,
          rule: rule.name,
        });
      }
    }
  }
}

walk(ROOT);

if (findings.length > 0) {
  console.error(`SECRET SCAN FAILED: ${findings.length} finding(s) across ${filesScanned} files:`);
  for (const f of findings) {
    console.error(`  - ${f.file}:${f.line} [${f.rule}]`);
  }
  process.exit(1);
}

console.log(`SECRET SCAN PASSED: 0 secret leaks across ${filesScanned} scanned repository files.`);
