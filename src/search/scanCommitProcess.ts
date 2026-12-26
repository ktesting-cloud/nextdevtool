import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Baseline } from './editCheck.js';
import { scanCommit, type ScannedProject } from './gitBaseline.js';
import { keepHeapSmall } from './memory.js';

type Answer = { state: Baseline } | { failed: string };

/** The separate process could not start, or it stopped before it answered. */
export class ScanProcessError extends Error {}

/**
 * Scan a commit in a process of its own. The scan needs as much memory as the project itself,
 * and Node keeps memory it has used, so only a process that ends gives it back.
 */
export function scanCommitApart(project: ScannedProject, commit: string): Promise<Baseline> {
  return new Promise((resolve, reject) => {
    const { projectRoot, workspaceRoot, displayRoot } = project;
    // Stdout belongs to the MCP protocol, so nothing the scan prints may go there.
    const child = fork(fileURLToPath(import.meta.url), [], { serialization: 'advanced', execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let answer: Answer | undefined;
    child.once('message', (message) => { answer = message as Answer; });
    child.once('error', (error) => reject(new ScanProcessError(`the separate process for it could not start: ${error.message}`)));
    child.once('close', (code, signal) => {
      if (!answer) reject(new ScanProcessError(`the separate process for it stopped early (${signal ?? `code ${code}`})`));
      else if ('failed' in answer) reject(new Error(answer.failed));
      else resolve(answer.state);
    });
    // A failed send is followed by one of the events above.
    child.send({ project: { projectRoot, workspaceRoot, displayRoot }, commit }, () => undefined);
  });
}

if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) {
  keepHeapSmall();
  // The server has stopped, so nobody waits for the answer.
  process.once('disconnect', () => process.exit());
  process.once('message', async ({ project, commit }: { project: ScannedProject; commit: string }) => {
    const answer: Answer = await scanCommit(project, commit).then(
      (state) => ({ state }),
      (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }),
    );
    process.send!(answer, () => process.exit());
  });
}
