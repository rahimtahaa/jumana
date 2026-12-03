import { parseUniversalSourceTextClient, type FileParseSummary } from '../lib/fileSourceParser';

interface WorkerPayload {
  files: Array<{ name: string; content: string }>;
  baseUrl?: string;
}

self.onmessage = (event: MessageEvent<WorkerPayload>) => {
  try {
    const files = Array.isArray(event.data?.files) ? event.data.files : [];
    const baseUrl = event.data?.baseUrl || '';
    const summaries: FileParseSummary[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      summaries.push(
        parseUniversalSourceTextClient(f.content, {
          fileName: f.name,
          baseUrl,
        })
      );
      self.postMessage({ type: 'progress', done: i + 1, total: files.length });
    }
    self.postMessage({ type: 'done', summaries });
  } catch (err) {
    self.postMessage({
      type: 'error',
      error: err instanceof Error ? err.message : 'Worker failed to parse source files',
    });
  }
};
