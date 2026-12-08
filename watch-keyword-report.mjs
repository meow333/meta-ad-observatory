import fs from 'node:fs/promises';
import path from 'node:path';
const source = process.argv[2];
if (!source) throw new Error('Pass the expected completed snapshot path.');
console.log(`Waiting for ${path.basename(source)}. The active browser search must stay open.`);
const deadline = Date.now() + 6 * 60 * 60 * 1000;
let ready = false;
while (Date.now() < deadline) {
  try {
    const snapshot = JSON.parse(await fs.readFile(source, 'utf8'));
    if (!snapshot.complete) throw new Error('The search ended with partial results. No complete CSV report was produced.');
    ready = true; break;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  await new Promise(resolve => setTimeout(resolve, 3000));
}
if (!ready) throw new Error('The completed snapshot was not saved within six hours.');
await import('./export-keyword-report.mjs');
