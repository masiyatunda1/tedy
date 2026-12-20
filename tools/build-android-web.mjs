import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const source = path.resolve('milkyway');
const webDir = path.resolve('android/capacitor-web');
const requiredFiles = [
  'index.html',
  'manifest.json',
  'sw.js',
  'splash.css',
  'splash.js',
  'brand/qunda-icon.webp',
  'brand/qunda-lockup.webp',
  'app/main.js',
];

for (const file of requiredFiles) {
  if (!existsSync(path.join(source, file))) {
    throw new Error(`Android web source is missing ${file}.`);
  }
}

rmSync(webDir, { recursive: true, force: true });
mkdirSync(path.dirname(webDir), { recursive: true });
cpSync(source, webDir, {
  recursive: true,
  filter: file => path.relative(source, file).split(path.sep)[0] !== 'download',
});

for (const file of requiredFiles) {
  if (!existsSync(path.join(webDir, file))) {
    throw new Error(`Android web staging did not produce ${file}.`);
  }
}

console.log(`Android web assets staged in ${path.relative(process.cwd(), webDir)}.`);
