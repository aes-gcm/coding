// Is draw() the same as the simulator? node test/compare.mjs <shot.png> <page.json>
import { readFileSync } from 'node:fs';
import { draw } from './glass.mjs';
import { readPng } from './png.mjs';
const shot = readPng(readFileSync(process.argv[2])), j = JSON.parse(readFileSync(process.argv[3], 'utf8')), px = draw(j.page, j.state);
let lit = 0, both = 0, mine = 0;
for (let i = 0; i < px.length; i++) { const a = shot.data[i * 4 + 3] > 0, b = px[i] > 0; if (a) lit++; if (b) mine++; if (a && b) both++; }
console.log(`simulator ${lit} lit, here ${mine}, in both ${both}`);
