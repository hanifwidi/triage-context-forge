/**
 * Parse every source file with @babel/parser to prove the JavaScript and
 * JSX are syntactically valid. Forge apps have no `npm run build` step
 * for UI Kit (the bundling happens at `forge deploy`, which needs auth),
 * so this plus `npm test`, `npm run lint` and `forge lint` is the local
 * build-equivalent for phase 1. Run with: node test/syntax-check.js
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('@babel/parser');

const SRC_DIR = path.join(__dirname, '..', 'src');
const files = [];

(function walk(dir) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(js|jsx)$/.test(entry.name)) files.push(full);
  });
})(SRC_DIR);

let failed = false;
files.forEach((file) => {
  const code = fs.readFileSync(file, 'utf8');
  try {
    parse(code, {
      sourceType: 'module',
      plugins: ['jsx'],
    });
    console.log(`ok - ${path.relative(process.cwd(), file)}`);
  } catch (error) {
    failed = true;
    console.error(`FAIL - ${path.relative(process.cwd(), file)}: ${error.message}`);
  }
});

if (failed) {
  console.error('Syntax check failed.');
  process.exit(1);
}
console.log('Syntax check passed.');
