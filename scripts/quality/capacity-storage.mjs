import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { readEnduranceStoragePlan } from './capacity-endurance.mjs';

const { values } = parseArgs({ options: { sample: { type: 'string' }, budget: { type: 'string' }, 'scratch-dir': { type: 'string' } } });
assert.ok(values.sample && values.budget && values['scratch-dir'],
  'Supply --sample <endurance JSONL>, --budget <storage allowances JSON>, and --scratch-dir <path>');
const report = await readEnduranceStoragePlan(values.sample, values.budget, values['scratch-dir']);
console.log(JSON.stringify(report));
if (!report.fitsStorageBudget) process.exitCode = 2;
