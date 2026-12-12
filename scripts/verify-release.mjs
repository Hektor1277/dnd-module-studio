import { spawn } from 'node:child_process';

const commands = [
  ['npm', ['test']],
  ['npm', ['run', 'build']],
  ['npm', ['run', 'verify:font-fallback']],
  ['npm', ['run', 'compile:layout-matrix']],
  ['npm', ['run', 'compile:column-settings']],
  ['npm', ['run', 'compile:style-suite']],
  ['npm', ['run', 'compile:chapter-toc']],
  ['npm', ['run', 'compile:component-flow']],
  ['npm', ['run', 'compile:image-layout-smoke']],
  ['npm', ['run', 'compile:image-consistency']],
  ['npm', ['run', 'compile:image-alpha']],
  ['npm', ['run', 'compile:stat-block-smoke']],
  ['npm', ['run', 'compile:table-smoke']],
  ['npm', ['run', 'compile:flow-stress']],
  ['npm', ['run', 'compile:column-table-stress']],
  ['npm', ['run', 'compile:comprehensive']],
];

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

for (const [command, args] of commands) {
  console.log(`\n>>> ${command} ${args.join(' ')}`);
  const exitCode = await new Promise((resolve, reject) => {
    // npm is a .cmd shim on Windows; since Node 20.12 spawning it with
    // shell:false fails with EINVAL, so run it through the command shell there.
    const child = spawn(command === 'npm' ? npm : command, args, {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (signal) reject(new Error(`${command} terminated by ${signal}`));
      else resolve(code ?? 1);
    });
  });
  if (exitCode !== 0) {
    console.error(`Release verification stopped: ${command} ${args.join(' ')}`);
    process.exit(exitCode);
  }
}

console.log('\nRelease verification passed.');
