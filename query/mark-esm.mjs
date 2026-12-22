// Makes Node.js treat the .js files in dist/esm as ES modules, since the package itself defaults to CommonJS
import { writeFileSync } from 'node:fs';

writeFileSync(new URL('./dist/esm/package.json', import.meta.url), '{ "type": "module" }\n');
