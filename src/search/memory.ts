import v8 from 'node:v8';

/**
 * Collect garbage once the heap is 30% above what is in use. By default V8 lets the heap of an app with
 * thousands of files grow to several times that between calls, for no measurable gain in speed here.
 * Call it before the scan. A V8 version without this setting prints a warning and goes on.
 */
export function keepHeapSmall(): void {
  v8.setFlagsFromString('--heap-growing-percent=30');
}
