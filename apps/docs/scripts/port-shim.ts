// Preloaded when the transcripts run examples/quickstart/client.ts as is: the sample
// targets localhost:3000, and the capture serves the API on a random free port.
const port = process.env.SHIM_PORT;
const original = globalThis.fetch;
const rewrite = (url: string) => (port ? url.replace("//localhost:3000", `//localhost:${port}`) : url);
globalThis.fetch = Object.assign(
  (input: RequestInfo | URL, init?: RequestInit) =>
    input instanceof Request ? original(new Request(rewrite(input.url), input), init) : original(rewrite(String(input)), init),
  original,
);
