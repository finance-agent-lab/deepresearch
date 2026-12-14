// Server-side limits in milliseconds. Read at use time so runtime settings
// also apply to standalone builds and to the Node verification clients.
export function timeouts(env: NodeJS.ProcessEnv = process.env) {
  const read = (name: string, defaultMs: number) => {
    const key = 'VANE_' + name + '_TIMEOUT_MS';
    const raw = env[key]?.trim();
    if (!raw) return defaultMs;
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 2147483647)
      throw new Error('Invalid timeout setting: ' + key);
    return Number(raw);
  };
  return {
    page: read('PAGE', 90000),
    render: read('RENDER', 45000),
    search: read('SEARCH', 60000),
    model: read('MODEL', 600000),
    vision: read('VISION', 180000),
    webPdf: read('WEB_PDF', 600000),
    uploadPdf: read('UPLOAD_PDF', 1200000),
    report: read('REPORT', 7200000),
  };
}
