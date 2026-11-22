import fs from 'node:fs';
import path from 'node:path';

const langDir = path.resolve(process.cwd(), 'src/i18n/lang/en-US');
if (!fs.existsSync(langDir)) {
  console.error('[i18n] Missing canonical en-US locale directory:', langDir);
  process.exit(1);
}

const localeFiles = fs.readdirSync(langDir).filter((f) => f.endsWith('.ts') && f !== 'index.ts');
if (localeFiles.length === 0) {
  console.error('[i18n] No locale modules found in', langDir);
  process.exit(1);
}

let nonEmptyFiles = 0;
for (const file of localeFiles) {
  const content = fs.readFileSync(path.join(langDir, file), 'utf8').trim();
  if (content.length > 0) {
    nonEmptyFiles += 1;
  }
}

console.log(`[i18n] Verified ${nonEmptyFiles}/${localeFiles.length} en-US locale modules.`);
