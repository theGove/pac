// Build-time inputs (see scripts/build.js): word lists are bundled as text, the config is defined by esbuild.
declare module '*.txt' { const text: string; export default text; }
declare module '*.css' { const text: string; export default text; }
declare const __PAC_CONFIG__: { operatorApi: string, publisherKeys: string[], stewardKey: string, registryOrigin: string, witnesses?: string, witnessQuorum?: number, version: string };
