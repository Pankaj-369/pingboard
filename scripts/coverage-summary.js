// Prints a Markdown table of each workspace's coverage (from vitest's json-summary
// reporter), for the GitHub Actions job summary. Workspaces without a report are listed
// as missing, e.g. when their tests failed before writing one.
import { readFileSync } from 'node:fs';

const workspaces = ['api', 'web'];
const metrics = ['statements', 'branches', 'functions', 'lines'];

const lines = [
  '## Coverage',
  '',
  `| Workspace | ${metrics.join(' | ')} |`,
  `| --- | ${metrics.map(() => '---:').join(' | ')} |`,
];
for (const name of workspaces) {
  try {
    const { total } = JSON.parse(
      readFileSync(new URL(`../apps/${name}/coverage/coverage-summary.json`, import.meta.url)),
    );
    lines.push(`| ${name} | ${metrics.map((m) => `${total[m].pct}%`).join(' | ')} |`);
  } catch {
    lines.push(`| ${name} | ${metrics.map(() => 'no report').join(' | ')} |`);
  }
}
console.log(lines.join('\n'));
