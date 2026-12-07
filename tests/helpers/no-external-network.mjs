const originalFetch = globalThis.fetch;
let blocked = 0;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    blocked++;
    throw new Error('Offline acceptance blocked a real external fetch. Inject a test provider.');
  }
  return originalFetch(input, init);
};
process.on('exit', () => {
  if (blocked) { process.stderr.write(`Offline acceptance blocked ${blocked} external request attempt(s).\n`); process.exitCode = 1; }
});
