import type { TestEvent } from 'node:test/reporters';

// El reporter «spec» resume como 'test failed' la muerte del proceso de un archivo de pruebas y oculta
// su código de salida. En Windows, 3221226505 (0xC0000409) y 3221225477 (0xC0000005) son caídas nativas.
export default async function* exitReporter(source: AsyncIterable<TestEvent>) {
  for await (const event of source) {
    if (event.type !== 'test:fail') continue;
    const { exitCode, signal } = event.data.details.error as Error & { exitCode?: number | null; signal?: string | null };
    if (exitCode === undefined && signal === undefined) continue;
    const hex = typeof exitCode === 'number' ? ` (0x${exitCode.toString(16).toUpperCase()})` : '';
    yield `[proceso de pruebas] ${event.data.name}: exitCode=${exitCode}${hex} signal=${signal}\n`;
  }
}
